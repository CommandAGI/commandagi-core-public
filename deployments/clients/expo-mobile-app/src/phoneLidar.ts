/**
 * Phone LiDAR / depth → CommandAGI `lidar` stream — a capability-gated {@link PointCloudSource}.
 *
 * STATUS: stubbed-unavailable by default. Expo SDK 52 ships **no** module that exposes the iPhone
 * Pro / iPad Pro ARKit LiDAR depth map or a fused point cloud to JS (there is no `expo-arkit` /
 * depth module here). Rather than fake data, the default source reports `available() === false`, so
 * host-core never announces a lidar channel on phones that can't really produce one — exactly the
 * "if available" contract.
 *
 * The seam is real, though: when a depth/ARKit module (a custom native module, or a future Expo one)
 * becomes available, inject a {@link LidarBackend} that yields `cagipcd1` point-cloud frames and this
 * source lights up with zero changes to host-core or the robot wiring.
 */
import type { PointCloudSample, PointCloudSource } from "@commandagi/host-core";

/** The native surface a real on-embodiment LiDAR/depth provider would implement. */
export interface LidarBackend {
  /** Is a depth/LiDAR sensor present AND permitted on this embodiment? */
  isSupported(): Promise<boolean>;
  /** Pull the latest fused point cloud as a `cagipcd1` blob (base64), or null. */
  pullPointCloud(): Promise<{ base64: string; format: string } | null>;
  /** Optional: start/stop the underlying depth session for a remote on/off. */
  setEnabled?(on: boolean): Promise<void> | void;
}

export interface PhoneLidarOptions {
  /** Inject a real backend when one exists; omit to get the always-unavailable stub. */
  backend?: LidarBackend;
}

export class PhoneLidarSource implements PointCloudSource {
  private readonly backend?: LidarBackend;

  constructor(opts: PhoneLidarOptions = {}) {
    this.backend = opts.backend;
  }

  async available(): Promise<boolean> {
    if (!this.backend) return false; // stub: no Expo LiDAR module in this SDK
    try {
      return await this.backend.isSupported();
    } catch {
      return false;
    }
  }

  async pull(): Promise<PointCloudSample | null> {
    if (!this.backend) return null;
    try {
      const pc = await this.backend.pullPointCloud();
      if (!pc) return null;
      return { base64: pc.base64, format: pc.format, mime: "application/octet-stream" };
    } catch {
      return null;
    }
  }

  /** Remote on/off: start/stop the native depth session (so "off" actually powers the sensor down). */
  async setEnabled(on: boolean): Promise<void> {
    try {
      await this.backend?.setEnabled?.(on);
    } catch {
      /* ignore — the host still gates publishing */
    }
  }
}
