jest.mock("react-native-web/dist/exports/Platform", () => ({ OS: "android" }), { virtual: true });

import { PhoneAudioSessionController } from "../../../src/phoneAudio";
import { MobileHostAudioVoiceShim, makeRealtimeVoiceEdgeIntegrations } from "./realtimeVoice";

describe("MobileHostAudioVoiceShim", () => {
  it("reports only bounded host-audio state", async () => {
    const session = new PhoneAudioSessionController();
    const provider = new MobileHostAudioVoiceShim({
      session,
      playbackAvailable: () => true,
    });

    expect(await provider.available()).toBe(true);
    expect(await provider.call("status", {})).toEqual({
      provider: "mobile-host-audio",
      platformSupported: true,
      captureEnabled: false,
      captureAuthority: "foreground-mic-toggle",
      input: "host-audio-channel",
      output: "host-audio-sink",
      playbackAvailable: true,
    });
  });

  it("rejects remote start without changing capture state", async () => {
    const session = new PhoneAudioSessionController();
    const provider = new MobileHostAudioVoiceShim({ session });

    await expect(provider.call("start", {})).rejects.toThrow("user_initiated_operation_required");
    expect(session.status()).toEqual({ captureEnabled: false, revision: 0 });
  });

  it("lets a remote stop disable foreground-started capture", async () => {
    const session = new PhoneAudioSessionController();
    const observed: boolean[] = [];
    session.subscribe(({ captureEnabled }) => observed.push(captureEnabled));
    session.startFromForeground();
    const provider = new MobileHostAudioVoiceShim({ session });

    expect(await provider.call("stop", {})).toMatchObject({ captureEnabled: false });
    expect(session.status()).toEqual({ captureEnabled: false, revision: 2 });
    expect(observed).toEqual([false, true, false]);
  });

  it("registers the exact manifest identity only when a session is injected", () => {
    const session = new PhoneAudioSessionController();
    expect(makeRealtimeVoiceEdgeIntegrations()).toEqual([]);
    expect(
      makeRealtimeVoiceEdgeIntegrations({ session }).map(({ id, shim }) => [id, shim]),
    ).toEqual([["realtime-voice", "realtime-voice/mobile-host-audio"]]);
  });
});
