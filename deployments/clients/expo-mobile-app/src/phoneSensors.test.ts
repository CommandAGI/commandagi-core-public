/**
 * Pure-logic tests for the phone sensor sources. We drive them with injected fake backends so no
 * native module (expo-av / expo-file-system / ARKit) is touched — exercising the capability gating
 * and the clip→AudioSample / pointcloud→PointCloudSample mapping.
 */
import { PhoneAudioSessionController, PhoneAudioSource, type AudioBackend } from "./phoneAudio";
import { PhoneLidarSource, type LidarBackend } from "./phoneLidar";

function audioBackend(over: Partial<AudioBackend> = {}): AudioBackend {
  return {
    hasPermission: async () => true,
    recordClip: async () => ({ uri: "file:///clip.m4a", mime: "audio/mp4", format: "aac" }),
    readBase64: async () => "QUJD",
    ...over,
  };
}

describe("PhoneAudioSource", () => {
  it("is unavailable when mic permission is denied (no channel announced)", async () => {
    const src = new PhoneAudioSource({
      backend: audioBackend({ hasPermission: async () => false }),
    });
    expect(await src.available()).toBe(false);
  });

  it("is available when mic permission is granted", async () => {
    const src = new PhoneAudioSource({ backend: audioBackend() });
    expect(await src.available()).toBe(true);
  });

  it("maps a recorded clip into an AudioSample (base64 + mime + format)", async () => {
    const src = new PhoneAudioSource({ backend: audioBackend() });
    const sample = await src.pull();
    expect(sample).toEqual({ base64: "QUJD", mime: "audio/mp4", format: "aac" });
  });

  it("returns null when recording fails", async () => {
    const src = new PhoneAudioSource({ backend: audioBackend({ recordClip: async () => null }) });
    expect(await src.pull()).toBeNull();
  });

  it("returns null when the clip can't be read back", async () => {
    const src = new PhoneAudioSource({ backend: audioBackend({ readBase64: async () => null }) });
    expect(await src.pull()).toBeNull();
  });

  it("does not overlap two recordings (busy ⇒ null)", async () => {
    let active = 0;
    let maxActive = 0;
    const src = new PhoneAudioSource({
      backend: audioBackend({
        recordClip: async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 5));
          active--;
          return { uri: "file:///c.m4a", mime: "audio/mp4", format: "aac" };
        },
      }),
    });
    const [a, b] = await Promise.all([src.pull(), src.pull()]);
    // One of the two concurrent pulls is rejected as busy.
    expect([a, b].filter((x) => x === null)).toHaveLength(1);
    expect(maxActive).toBe(1);
  });

  it("requires the foreground session authority and refuses remote enable", async () => {
    const session = new PhoneAudioSessionController();
    const recordClip = jest.fn(audioBackend().recordClip);
    const src = new PhoneAudioSource({
      backend: audioBackend({ recordClip }),
      session,
    });

    expect(await src.pull()).toBeNull();
    src.setEnabled(true);
    expect(await src.pull()).toBeNull();
    expect(recordClip).not.toHaveBeenCalled();

    session.startFromForeground();
    expect(await src.pull()).toEqual({ base64: "QUJD", mime: "audio/mp4", format: "aac" });
    expect(recordClip).toHaveBeenCalledTimes(1);
  });

  it("stops an in-flight clip and drops its result when capture is revoked", async () => {
    const session = new PhoneAudioSessionController();
    session.startFromForeground();
    let release!: (clip: Awaited<ReturnType<AudioBackend["recordClip"]>>) => void;
    const stopRecording = jest.fn();
    const backend = audioBackend({
      recordClip: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      stopRecording,
    });
    const src = new PhoneAudioSource({ backend, session });
    const pending = src.pull();

    src.setEnabled(false);
    release({ uri: "file:///stopped.m4a", mime: "audio/mp4", format: "aac" });

    expect(await pending).toBeNull();
    expect(stopRecording).toHaveBeenCalledTimes(1);
  });

  it("unsubscribes the session listener when HostClient disposes the source", () => {
    const session = new PhoneAudioSessionController();
    session.startFromForeground();
    const stopRecording = jest.fn();
    const src = new PhoneAudioSource({
      backend: audioBackend({ stopRecording }),
      session,
    });

    src.dispose();
    session.stop();

    expect(stopRecording).toHaveBeenCalledTimes(1);
  });
});

describe("PhoneLidarSource", () => {
  it("is unavailable (stub) when no backend is injected — phones without a depth module", async () => {
    const src = new PhoneLidarSource();
    expect(await src.available()).toBe(false);
    expect(await src.pull()).toBeNull();
  });

  it("reflects an injected backend's support and maps a cagipcd1 frame", async () => {
    const backend: LidarBackend = {
      isSupported: async () => true,
      pullPointCloud: async () => ({ base64: "Q0FHSVBDRDE", format: "cagipcd1" }),
    };
    const src = new PhoneLidarSource({ backend });
    expect(await src.available()).toBe(true);
    expect(await src.pull()).toEqual({
      base64: "Q0FHSVBDRDE",
      format: "cagipcd1",
      mime: "application/octet-stream",
    });
  });

  it("is unavailable when an injected backend reports the sensor unsupported", async () => {
    const backend: LidarBackend = {
      isSupported: async () => false,
      pullPointCloud: async () => null,
    };
    const src = new PhoneLidarSource({ backend });
    expect(await src.available()).toBe(false);
  });
});
