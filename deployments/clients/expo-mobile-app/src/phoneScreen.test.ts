import { PhoneScreenSessionController, PhoneScreenSource, type ScreenBackend } from "./phoneScreen";

function backend(overrides: Partial<ScreenBackend> = {}): jest.Mocked<ScreenBackend> {
  return {
    isSupported: jest.fn(async () => true),
    start: jest.fn(async () => true),
    stop: jest.fn(async () => {}),
    pullFrame: jest.fn(async () => "/9j/2Q=="),
    ...overrides,
  } as jest.Mocked<ScreenBackend>;
}

describe("PhoneScreenSessionController", () => {
  it("requires a foreground start and a real first frame before the host source is available", async () => {
    const native = backend();
    const session = new PhoneScreenSessionController({
      backend: native,
      firstFrameTimeoutMs: 20,
      firstFramePollMs: 1,
    });
    const source = new PhoneScreenSource({ session });

    expect(await source.available()).toBe(false);
    expect(native.start).not.toHaveBeenCalled();

    await expect(session.startFromForeground()).resolves.toBe(true);
    expect(native.start).toHaveBeenCalledTimes(1);
    expect(session.status()).toMatchObject({
      platformSupported: true,
      startRequested: false,
      captureEnabled: true,
      frameReady: true,
    });
    await expect(source.available()).resolves.toBe(true);
    await expect(source.pull()).resolves.toEqual({
      base64: "/9j/2Q==",
      mime: "image/jpeg",
      width: 0,
      height: 0,
    });
  });

  it("lets remote control stop but never start or restart capture", async () => {
    const native = backend();
    const session = new PhoneScreenSessionController({
      backend: native,
      firstFrameTimeoutMs: 20,
      firstFramePollMs: 1,
    });
    const source = new PhoneScreenSource({ session });
    await session.startFromForeground();

    await source.setEnabled(false);
    expect(session.status().captureEnabled).toBe(false);
    expect(native.stop).toHaveBeenCalledTimes(1);

    await source.setEnabled(true);
    expect(session.status().captureEnabled).toBe(false);
    expect(native.start).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the system UI never produces a frame", async () => {
    const native = backend({ pullFrame: jest.fn(async () => null) });
    const session = new PhoneScreenSessionController({
      backend: native,
      firstFrameTimeoutMs: 1,
      firstFramePollMs: 1,
    });

    await expect(session.startFromForeground()).resolves.toBe(false);
    expect(session.status()).toMatchObject({
      startRequested: false,
      captureEnabled: false,
      frameReady: false,
    });
    expect(native.stop).toHaveBeenCalledTimes(1);
  });

  it("disables local egress before awaiting native teardown", async () => {
    let finishStop: (() => void) | undefined;
    const native = backend({
      stop: jest.fn(() => new Promise<void>((resolve) => (finishStop = resolve))),
    });
    const session = new PhoneScreenSessionController({
      backend: native,
      firstFrameTimeoutMs: 20,
      firstFramePollMs: 1,
    });
    await session.startFromForeground();

    const stopping = session.stop();
    expect(session.status().captureEnabled).toBe(false);
    await expect(session.pullFrame()).resolves.toBeNull();
    finishStop?.();
    await stopping;
  });
});
