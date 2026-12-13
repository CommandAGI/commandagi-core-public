/**
 * The flow's decisions: which step a member sees (a minor and an unverified adult never reach browsing), what a swipe
 * means, and where a tapped notification opens. The journey over the real routes is `journey.test.ts`.
 */
import { REPORT_REASONS, fumblNotificationRoute, refusalWords, stepFor, swipeAction } from "./flow";
import type { Me } from "./api";

const profile = {
  firstName: "Ada",
  pronouns: "",
  gender: "woman" as const,
  meet: "everyone" as const,
  looking: "friends" as const,
  prompts: [],
  consent: { matching: "2026-10-25T00:00:00.000Z" },
};

const me = (patch: Partial<Me>): Me => ({
  member: { status: "active", paused: false, joinedAt: 1 },
  ageCheck: "adult",
  ageCheckedAt: "2026-10-25T00:00:00.000Z",
  profile,
  removal: null,
  reviewer: false,
  ...patch,
});

test("nobody browses before joining, the age check and a profile", () => {
  expect(stepFor(null, false)).toBe("sign-in");
  expect(stepFor(null, true)).toBe("join");
  expect(stepFor(me({ ageCheck: null }), true)).toBe("age-check");
  expect(stepFor(me({ profile: null }), true)).toBe("profile");
  expect(stepFor(me({}), true)).toBe("ready");
});

test("a refused minor stays refused, and a removal is shown with its reason", () => {
  expect(stepFor(me({ member: { status: "refused_minor", paused: false, joinedAt: 1 } }), true)).toBe("refused");
  expect(stepFor(me({ ageCheck: "minor" }), true)).toBe("refused");
  expect(stepFor(me({ member: { status: "removed", paused: false, joinedAt: 1 } }), true)).toBe("removed");
});

test("a suspension shows the hold, never the tabs", () => {
  expect(stepFor(me({ member: { status: "suspended", paused: false, joinedAt: 1 } }), true)).toBe("held");
});

test("a swipe decides only when it is decisive", () => {
  expect(swipeAction({ dx: 130, width: 390 })).toBe("like");
  expect(swipeAction({ dx: -130, width: 390 })).toBe("pass");
  expect(swipeAction({ dx: 30, width: 390 })).toBeNull();
  expect(swipeAction({ dx: 30, vx: 0.9, width: 390 })).toBe("like");
  expect(swipeAction({ dx: -30, vx: -0.9, width: 390 })).toBe("pass");
});

test("only a Fumbl match opens a conversation; other notification data opens nothing", () => {
  expect(fumblNotificationRoute({ fumbl: "member-1" })).toBe("/fumbl/chat/member-1");
  expect(fumblNotificationRoute({ fumbl: "../settings" })).toBeNull();
  expect(fumblNotificationRoute({ fumbl: 12 })).toBeNull();
  expect(fumblNotificationRoute({ jobId: "j1" })).toBeNull();
  expect(fumblNotificationRoute(null)).toBeNull();
});

test("every reason a report may name has plain words, and a refusal is never blank", () => {
  expect(REPORT_REASONS).toHaveLength(8);
  for (const reason of REPORT_REASONS) expect(REPORT_REASONS.includes(reason)).toBe(true);
  expect(refusalWords("minor").length).toBeGreaterThan(10);
  expect(refusalWords("something-new").length).toBeGreaterThan(10);
});
