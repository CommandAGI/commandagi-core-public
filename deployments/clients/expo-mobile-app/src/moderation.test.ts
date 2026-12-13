/**
 * REPORT AND BLOCK FROM THE PHONE'S BOUNTY BROWSE (docs/moderation.md; Apple guideline 1.2).
 *
 * A capture bounty is another account's words on a screen the person is looking at, so the phone carries the same two
 * controls the shell puts beside content. What is worth pinning away from the screen is the part a mistake would make
 * silently wrong: the ref the API resolves (a bounty by its id, never an account named by the phone), the reason from
 * the fixed list, and the refusal a person sees when the API says no. The API itself is exercised in the worker's
 * `src/routes/people.test.ts`; here the stub stands at `fetch`, the edge this client cannot run.
 */
// `./config` pulls expo-secure-store (globally mocked) — fine.
import { setApiKey, setBaseUrl } from "./config";
import { REPORT_REASONS, blockAccountOf, blockedAccounts, bountyRef, refusalWords, reportContent } from "./moderation";

const calls: Array<{ url: string; method: string; body: unknown; auth: string | undefined }> = [];

function stubFetch(status: number, body: unknown) {
  calls.length = 0;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({
      url: String(url),
      method: init.method ?? "GET",
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      auth: (init.headers as Record<string, string> | undefined)?.authorization,
    });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

test("a bounty is reported and blocked by its ref, with the reason from the fixed list", async () => {
  setBaseUrl("https://api.example");
  setApiKey("pk_test");

  stubFetch(201, { caseId: "c1", status: "received" });
  const filed = await reportContent({ ref: bountyRef("b_1"), reason: "harassment", note: "their words" });
  expect(filed).toEqual({ caseId: "c1", status: "received" });
  expect(calls[0].url).toBe("https://api.example/v1/reports");
  expect(calls[0].method).toBe("POST");
  expect(calls[0].auth).toBe("Bearer pk_test");
  // The phone never names an account: the API resolves the bounty's poster.
  expect(calls[0].body).toEqual({ ref: "bounty:b_1", reason: "harassment", note: "their words" });

  stubFetch(200, { account: "acct:user:u_2", blocked: [{ account: "acct:user:u_2", name: "Other" }], leftThreads: 0 });
  const blocked = await blockAccountOf(bountyRef("b_1"));
  expect(calls[0].url).toBe("https://api.example/v1/me/blocked");
  expect(calls[0].body).toEqual({ ref: "bounty:b_1" });
  expect(blocked.account).toBe("acct:user:u_2");

  stubFetch(200, { blocked: [{ account: "acct:user:u_2", name: "Other" }] });
  expect(await blockedAccounts()).toEqual([{ account: "acct:user:u_2", name: "Other" }]);
  expect(calls[0].url).toBe("https://api.example/v1/me/blocked");
});

test("the reasons are the API's list, each with words a person reads", () => {
  expect(REPORT_REASONS.map((r) => r.id)).toEqual(["spam", "harassment", "hate", "sexual", "violence", "illegal", "copyright", "privacy", "other"]);
  for (const r of REPORT_REASONS) expect(r.label().length).toBeGreaterThan(2);
});

test("a program's token is told to use a key of its own, and a bad reason is its own answer", async () => {
  setBaseUrl("https://api.example");
  stubFetch(403, { error: "named_principal_required" });
  await expect(blockAccountOf("bounty:b_1")).rejects.toThrow("named_principal_required");
  expect(refusalWords(Object.assign(new Error("named_principal_required"), { code: "named_principal_required" }))).toMatch(/your own key/);

  stubFetch(400, { error: "bad_reason" });
  await expect(reportContent({ ref: "bounty:b_1", reason: "other" })).rejects.toMatchObject({ code: "bad_reason", status: 400 });
});
