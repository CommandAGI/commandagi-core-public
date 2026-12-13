/**
 * THE WORKER GATE'S DIRECTION.
 *
 * `robot.tsx` decides whether this phone may go online, and the decision is a compliance one: going
 * online FOR PAY needs an onboarded worker (KYC + a payout entity). Two properties of that decision
 * are worth pinning down away from the component, because both were wrong and neither is visible in a
 * render:
 *
 *  1. it must fail CLOSED — an unreadable status must not remove the check;
 *  2. it must not apply to a phone answering to its OWNER'S agent, which sells nothing.
 *
 * Expressed as the predicate the component branches on, so the test is about the rule rather than
 * about JSX.
 */
// `worker.ts` pulls in `expo-crypto`, whose entrypoint jest-expo/node does not transform. Only
// `workerReady` is under test here and it touches none of it, so the module is stubbed rather than
// the predicate reimplemented — a second copy of the readiness rule would pass for a wrong one.
jest.mock("expo-crypto", () => ({}), { virtual: true });
jest.mock("./config", () => ({
  getApiKey: async () => null,
  getBaseUrl: () => "",
  getWebUrl: () => "",
}));

import { workerReady, EMPTY_WORKER_STATUS } from "./worker";
import type { WorkerStatus } from "./worker";

/** The gate `robot.tsx` applies, extracted verbatim in shape. */
function gates(input: {
  fromJob: boolean;
  controlParam: boolean;
  apiKey: boolean;
  loaded: boolean;
  error: string | null;
  status: WorkerStatus;
}): "blocked-unreadable" | "blocked-onboarding" | "allowed" {
  if (!input.fromJob && !input.controlParam && input.apiKey && input.error)
    return "blocked-unreadable";
  if (!input.fromJob && !input.controlParam && input.apiKey && input.loaded && !workerReady(input.status))
    return "blocked-onboarding";
  return "allowed";
}

const base = {
  fromJob: false,
  controlParam: false,
  apiKey: true,
  loaded: true,
  error: null as string | null,
  status: EMPTY_WORKER_STATUS,
};

describe("the worker gate", () => {
  it("fails CLOSED when the status cannot be read", () => {
    // The regression: the probe left `loaded` false on error, and a gate written `loaded && !ready`
    // is skipped while that is false — so the check was strict when the network was up and ABSENT
    // when it was down, which is exactly backwards for a compliance gate.
    expect(gates({ ...base, error: "offline", loaded: false })).toBe("blocked-unreadable");
    expect(gates({ ...base, error: "offline", loaded: true })).toBe("blocked-unreadable");
  });

  it("blocks an un-onboarded account from going online for pay", () => {
    expect(gates(base)).toBe("blocked-onboarding");
  });

  it("does NOT gate a phone answering to its own owner's agent", () => {
    // Using a thing you own is not selling its time. Computers and Robots have never gated this;
    // Phones did only because the host happened to be mounted inside worker mode.
    expect(gates({ ...base, controlParam: true })).toBe("allowed");
    expect(gates({ ...base, controlParam: true, error: "offline" })).toBe("allowed");
    expect(gates({ ...base, controlParam: true, loaded: false })).toBe("allowed");
  });

  it("does not gate a job entry, which already implies an onboarded worker", () => {
    expect(gates({ ...base, fromJob: true })).toBe("allowed");
  });

  it("does not gate a signed-out device — there is nothing to check yet", () => {
    expect(gates({ ...base, apiKey: false })).toBe("allowed");
  });
});
