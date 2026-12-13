import { describe, expect, it } from "vitest";
import { centsOf, describeLawChange, mandateRequest, parameterValue, parseElements, refusalKey, reliefKindsFor, reliefProblems, scoreKey, stakesRaiseDeposit, toRemedies } from "./words";

const t = (key: string, v?: Record<string, string | number>) => `${key}${v ? JSON.stringify(v) : ""}`;

describe("coordination contract words", () => {
  it("reads every law change as a sentence with its arguments", () => {
    const param = (k: string) => `P(${k})`;
    const value = (k: string, n: number) => `${k}=${n}`;
    expect(describeLawChange({ op: "set_parameter", key: "rfcDepositCents", value: 500 }, t, param, value)).toBe('setParameter{"name":"P(rfcDepositCents)","value":"rfcDepositCents=500"}');
    expect(describeLawChange({ op: "repeal_duty", id: "privacy" }, t, param, value)).toBe('repealDuty{"id":"privacy"}');
    expect(describeLawChange({ op: "unrecognize_people", kind: "agent" }, t, param, value)).toBe('unrecognizePeople{"kind":"agent"}');
  });

  it("shows a parameter in the unit a person reads", () => {
    expect(parameterValue("lawRfcWindowMs", 14 * 86_400_000, String, t)).toBe('unitDays{"n":14}');
    expect(parameterValue("rfcDepositCents", 1000, (c) => `$${c / 100}`, t)).toBe("$10");
    expect(parameterValue("expeditedResponseMs", 60_000, String, t)).toBe('unitSeconds{"n":60}');
    expect(parameterValue("routingTemperatureMicroUsd", 2_000, String, t)).toBe('unitMicroUsd{"n":"0.002"}');
    expect(parameterValue("hotFlowMicroUsdPerSec", 10_000, String, t)).toBe('unitMicroUsdPerSec{"n":"0.01"}');
  });

  it("a stakes raise takes its deposit on the difference only", () => {
    expect(stakesRaiseDeposit(2_000, 1_000_000, 100)).toBe(9_980);
    expect(stakesRaiseDeposit(2_000, 1_000, 100)).toBe(0);
  });

  it("offers a penalty and an exclusion only on a criminal claim (kernel k8)", () => {
    expect(reliefKindsFor(false)).not.toContain("penalty");
    expect(reliefKindsFor(true)).toContain("exclusion");
  });

  it("names the harm and relief problems the kernel would refuse: no harm repaired twice, one penalty cap", () => {
    const p = { penaltyMultiplePermille: 2000, exclusionMaxMs: 180 * 86_400_000 };
    const paid = { id: "paid", description: "paid", amountCents: 500 };
    expect(reliefProblems([paid], [], false, p)).toEqual(["problemNoRelief"]);
    expect(reliefProblems([], [], false, p)).toEqual(["problemNoHarm", "problemNoRelief"]);
    expect(reliefProblems([paid], [{ kind: "penalty", description: "fine", harmIds: ["paid"], amountCents: 5 }], false, p)).toEqual(["problemCriminalOnly"]);
    const twice = [
      { kind: "compensation" as const, description: "a", harmIds: ["paid"], amountCents: 500 },
      { kind: "restitution" as const, description: "b", harmIds: ["paid"], amountCents: 500 },
    ];
    expect(reliefProblems([paid], twice, false, p)).toEqual(["problemExceedsHarm"]);
    expect(reliefProblems([paid], [{ kind: "compensation", description: "a", harmIds: ["paid", "other"], amountCents: 1 }], false, p).sort()).toEqual(["problemNoHarmForRemedy", "problemOneHarm"]);
    const pens = [
      { kind: "penalty" as const, description: "x", harmIds: ["paid"], amountCents: 600 },
      { kind: "penalty" as const, description: "y", harmIds: ["paid"], amountCents: 600 },
    ];
    expect(reliefProblems([paid], pens, true, p).sort()).toEqual(["problemOnePenalty", "problemPenaltyCap"]);
    expect(reliefProblems([paid], [{ kind: "exclusion", description: "bar", harmIds: ["paid"], durationDays: 400 }], true, p)).toEqual(["problemExclusionCap"]);
    expect(reliefProblems([paid, { ...paid }], [{ kind: "restitution", description: "r", harmIds: ["paid"], amountCents: 1 }], false, p)).toEqual(["problemHarmId"]);
    expect(reliefProblems([paid], [{ kind: "restitution", description: "refund", harmIds: ["paid"], amountCents: 500 }], false, p)).toEqual([]);
  });

  it("turns relief rows and typed dollars into the API's shapes", () => {
    expect(toRemedies([{ kind: "exclusion", description: " bar ", harmIds: ["h"], durationDays: 2 }])).toEqual([{ kind: "exclusion", harmIds: ["h"], description: "bar", durationMs: 172_800_000 }]);
    expect(centsOf("$12.5")).toBe(1250);
    expect(centsOf("-1")).toBeNull();
    expect(centsOf("1.234")).toBeNull();
  });

  it("maps refusal codes to catalog keys, kernel articles by their article", () => {
    expect(refusalKey("rfc.deposit")).toBe("rfc_deposit");
    expect(refusalKey("k6.interest")).toBe("kernel_k6");
    expect(refusalKey("something_new")).toBeNull();
    expect(refusalKey("digest_mismatch")).toBe("digest_mismatch");
    expect(refusalKey("rfc.duplicate_effect")).toBe("rfc_duplicate_effect");
  });

  it("reads an interpretation's score as a stance", () => {
    expect([-2, -1, 0, 1, 2].map(scoreKey)).toEqual(["strongly_oppose", "oppose", "neutral", "support", "strongly_support"]);
  });

  it("reads duty elements one per line", () => {
    expect(parseElements("taking: they took it\n\nno consent given")).toEqual([
      { id: "taking", text: "they took it" },
      { id: "element-2", text: "no consent given" },
    ]);
  });

  it("builds a mandate from the form, or says what is wrong", () => {
    const f = { insurance: "uninsured" as const, capital: "10000", min: "1000", max: "10000", ratePercent: "12", termDays: "360", installments: "12", borrowers: "persons" as const, openDays: "30" };
    expect(mandateRequest(f, 0)).toEqual({
      request: { insurance: "uninsured", capitalCents: 1_000_000, minFacilityCents: 100_000, maxFacilityCents: 1_000_000, rateBps: 1200, termMs: 360 * 86_400_000, installments: 12, borrowers: "persons", openUntil: 30 * 86_400_000 },
    });
    expect(mandateRequest({ ...f, max: "20000", ratePercent: "x" }, 0)).toEqual({ problems: ["problemBounds", "problemRate"] });
  });
});
