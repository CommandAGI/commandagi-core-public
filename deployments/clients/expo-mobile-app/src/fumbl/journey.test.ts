/**
 * The member flow as the app runs it, end to end: the phone's client (`api.ts`) against Fumbl's real HTTP routes, a
 * migrated database and a file-backed Drive (`deployments/platform/cloudflare/api-worker/src/test-support/fumbl-server.ts`).
 *
 * Two edges cannot run here, and only those are stood in for: the platform's OAuth sign-in (the server's `/test/person`
 * hands an account's own key) and Stripe Identity (its webhook's verified birth date is `/test/age`). Everything else —
 * joining, the age gate, the profile, discover, a match, a conversation, report, block, export and deletion — is the
 * product's own code over HTTP.
 *
 * Run: cd deployments/clients/expo-mobile-app && npx jest src/fumbl/journey.test.ts
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { createFumblApi, FumblError, type FumblApi, type Profile } from "./api";
import { stepFor } from "./flow";

const apiWorker = path.resolve(__dirname, "../../../../platform/cloudflare/api-worker");

jest.setTimeout(180_000);

const dobYearsAgo = (years: number): string => {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  d.setUTCDate(d.getUTCDate() + 1); // a day inside the last birthday, not on it
  return d.toISOString().slice(0, 10);
};

const profileFor = (firstName: string): Profile => ({
  firstName,
  pronouns: "",
  gender: "woman",
  meet: "everyone",
  looking: "friends",
  prompts: [{ q: "A perfect Sunday", a: "A long walk and a good book." }],
  consent: { matching: "2026-10-25T00:00:00.000Z" },
});

let server: ReturnType<typeof spawn>;
let base = "";

beforeAll(async () => {
  server = spawn(process.execPath, ["--import", "tsx", "src/test-support/fumbl-server.ts"], {
    cwd: apiWorker,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout = server.stdout;
  if (!stdout) throw new Error("the Fumbl server has no stdout");
  const port = await new Promise<number>((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`the Fumbl server did not start: ${out}`)), 120_000);
    stdout.setEncoding("utf8");
    stdout.on("data", (chunk: string) => {
      out += chunk;
      const line = out.split("\n").find((l) => l.trim().startsWith("{"));
      if (!line) return;
      clearTimeout(timer);
      resolve(JSON.parse(line).port as number);
    });
    server.on("exit", (code) => reject(new Error(`the Fumbl server exited (${code}): ${out}`)));
  });
  base = `http://127.0.0.1:${port}`;
});

afterAll(() => {
  server?.kill("SIGTERM");
});

const tokens = new Map<string, string>();

/** A person's CommandAGI account, signed in on the phone: `/test/person` hands what OAuth would. */
async function member(id: string): Promise<FumblApi> {
  const res = await fetch(`${base}/test/person`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id }),
  });
  const { token } = (await res.json()) as { token: string };
  tokens.set(id, token);
  return createFumblApi({ baseUrl: base, apiKey: token });
}

/** What Stripe Identity's webhook hands over once the document and selfie match. */
async function verifiedAdult(id: string, dateOfBirth: string): Promise<void> {
  await fetch(`${base}/test/age`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, dateOfBirth }),
  });
}

async function notices(id: string): Promise<{ category: string; title: string; body: string; data: Record<string, unknown>; readAt: number | null }[]> {
  const res = await fetch(`${base}/test/notifications?user=${encodeURIComponent(id)}`);
  return (await res.json()) as never;
}

const refusal = async (call: Promise<unknown>): Promise<string> => {
  try {
    await call;
    throw new Error("expected a refusal");
  } catch (e) {
    if (e instanceof FumblError) return e.code;
    throw e;
  }
};

test("a member joins, is age-checked, is matched, talks, reports, blocks and deletes — in the app", async () => {
  const ada = await member("ada");
  const ben = await member("ben");

  // Before joining there is no member: the gate asks for the date of birth, never a tick box.
  expect(stepFor(await ada.me(), true)).toBe("join");

  await ada.join(dobYearsAgo(34));
  const joined = await ada.me();
  expect(joined.member?.status).toBe("active");
  // A self-declared date is not enough: the app asks for the age check, and nothing is shown before it.
  expect(stepFor(joined, true)).toBe("age-check");
  expect(await refusal(ada.discover())).toBe("age_check_required");

  await verifiedAdult("ada", dobYearsAgo(34));
  expect(stepFor(await ada.me(), true)).toBe("profile");
  await ada.writeProfile(profileFor("Ada"));
  expect(stepFor(await ada.me(), true)).toBe("ready");

  // Ben is a joined adult with no age check yet: Ada must not see him, and he must not see her.
  await ben.join(dobYearsAgo(29));
  await ben.writeProfile(profileFor("Ben"));
  expect((await ada.discover()).profile).toBeNull();

  await verifiedAdult("ben", dobYearsAgo(29));

  const shown = (await ada.discover()).profile;
  expect(shown?.firstName).toBe("Ben");
  // What another member sees carries no gender, no "who I want to meet" and no account detail.
  expect(shown).not.toHaveProperty("gender");
  expect(shown).not.toHaveProperty("meet");

  expect((await ada.decide(shown!.id, true)).matched).toBe(false);
  expect((await ben.decide("ada", true)).matched).toBe(true);

  // Both people are told, in the app and on their phone, and the notice names no message text.
  const adaMatch = (await notices("ada")).filter((n) => n.category === "fumbl_match");
  const benMatch = (await notices("ben")).filter((n) => n.category === "fumbl_match");
  expect(adaMatch).toHaveLength(1);
  expect(benMatch).toHaveLength(1);
  expect(adaMatch[0].data.fumbl).toBe("ben");
  expect(benMatch[0].data.fumbl).toBe("ada");

  expect((await ada.matches()).matches.map((m) => m.id)).toEqual(["ben"]);
  expect((await ben.matches()).matches.map((m) => m.id)).toEqual(["ada"]);

  await ada.send("ben", "Hello Ben");
  const read = await ben.messages("ada");
  expect(read.messages).toHaveLength(1);
  expect(read.messages[0]).toMatchObject({ mine: false, body: "Hello Ben" });

  const messageNotices = async () => (await notices("ben")).filter((n) => n.category === "fumbl_message");
  expect(await messageNotices()).toHaveLength(1);
  expect(await messageNotices()).not.toEqual(expect.arrayContaining([expect.objectContaining({ body: "Hello Ben" })]));
  // A lively chat does not buzz once per line: one unread notice per conversation.
  await ada.send("ben", "Are you there?");
  await ada.send("ben", "No rush.");
  expect(await messageNotices()).toHaveLength(1);

  // Ben reports the conversation and blocks at once; Ada is not told, and the conversation closes for both.
  const filed = await ben.report({ subject: "ada", reason: "scam", includeMessages: true, block: true });
  expect(filed.report).toMatchObject({ reason: "scam", urgent: false, status: "open" });
  expect((await ben.matches()).matches).toEqual([]);
  expect(await refusal(ada.send("ben", "Still here?"))).toBe("no_match");

  const mine = (await ben.myReports()).reports;
  expect(mine).toHaveLength(1);
  expect(mine[0].status).toBe("open");
  expect((await ada.myReports()).reports).toHaveLength(0);

  // Export gives the member everything; deleting removes the profile, likes, matches and conversations at once.
  const exported = await ada.exportMine();
  expect(exported.profile).toMatchObject({ firstName: "Ada" });
  expect(await ada.deleteMine()).toMatchObject({ deleted: true });
  const gone = await ada.me();
  expect(gone.member).toBeNull();
  expect(gone.profile).toBeNull();
  expect(await refusal(ada.discover())).toBe("not_a_member");
  // What the other member chose stays: Ben's block and Ben's report are his own acts.
  expect((await ben.myReports()).reports).toHaveLength(1);
});

test("a date of birth under 18 is refused, and the refusal outlives a second try", async () => {
  const casey = await member("casey");
  expect(await refusal(casey.join(dobYearsAgo(17)))).toBe("minor");
  expect((await casey.me()).member?.status).toBe("refused_minor");
  expect(await refusal(casey.join(dobYearsAgo(30)))).toBe("minor");
  expect(stepFor(await casey.me(), true)).toBe("refused");
});

test("a member is not a reviewer, and the app never shows them the queue", async () => {
  const dana = await member("dana");
  await dana.join(dobYearsAgo(41));
  await verifiedAdult("dana", dobYearsAgo(41));
  await dana.writeProfile(profileFor("Dana"));
  expect((await dana.me()).reviewer).toBe(false);
  const queue = await fetch(`${base}/fumbl/reports`, { headers: { authorization: `Bearer ${tokens.get("dana")}` } });
  expect(queue.status).toBe(403);
});
