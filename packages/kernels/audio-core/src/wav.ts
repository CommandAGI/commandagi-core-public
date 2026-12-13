// WAV files (RIFF/WAVE): integer PCM of 8, 16, 24 and 32 bits and 32- and 64-bit float, plain or WAVE_FORMAT_EXTENSIBLE.
import type { Pcm } from "./performance";

export function decodeWav(bytes: Uint8Array): Pcm {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a WAV file (no RIFF/WAVE header)");
  let format = 0, channelCount = 0, sampleRate = 0, bits = 0, blockAlign = 0;
  let data: { at: number; length: number } | null = null;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = tag(at);
    const length = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt ") {
      format = view.getUint16(body, true);
      channelCount = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      blockAlign = view.getUint16(body + 12, true);
      bits = view.getUint16(body + 14, true);
      if (format === 0xfffe && length >= 26) format = view.getUint16(body + 24, true);
    } else if (id === "data") {
      data = { at: body, length: Math.min(length, bytes.length - body) };
    }
    at = body + length + (length & 1);
  }
  if (!data || !channelCount) throw new Error("WAV file has no fmt or no data chunk");
  if (format !== 1 && format !== 3) throw new Error(`WAV format ${format} is not PCM or float`);
  const frames = Math.floor(data.length / blockAlign);
  const channels = Array.from({ length: channelCount }, () => new Float32Array(frames));
  const width = bits / 8;
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < channelCount; c++) {
      const at = data.at + f * blockAlign + c * width;
      let v: number;
      if (format === 3) v = bits === 64 ? view.getFloat64(at, true) : view.getFloat32(at, true);
      else if (bits === 8) v = (view.getUint8(at) - 128) / 128;
      else if (bits === 16) v = view.getInt16(at, true) / 32768;
      else if (bits === 24) v = ((view.getInt8(at + 2) << 16) | (view.getUint8(at + 1) << 8) | view.getUint8(at)) / 8388608;
      else if (bits === 32) v = view.getInt32(at, true) / 2147483648;
      else throw new Error(`WAV of ${bits} bits is not read`);
      channels[c]![f] = v;
    }
  }
  return { sampleRate, channels };
}

export type WavFormat = "pcm16" | "pcm24" | "float32";

/** `pcm16` is dithered (triangular, from a fixed seed), so a quiet tail does not turn to distortion. */
export function encodeWav(pcm: Pcm, format: WavFormat = "pcm24"): Uint8Array {
  const channelCount = pcm.channels.length;
  const frames = pcm.channels[0]?.length ?? 0;
  const width = format === "pcm16" ? 2 : format === "pcm24" ? 3 : 4;
  const blockAlign = width * channelCount;
  const bytes = new Uint8Array(44 + frames * blockAlign);
  const view = new DataView(bytes.buffer);
  const put = (at: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  put(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  put(8, "WAVE");
  put(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, format === "float32" ? 3 : 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, pcm.sampleRate, true);
  view.setUint32(28, pcm.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, width * 8, true);
  put(36, "data");
  view.setUint32(40, frames * blockAlign, true);
  let noise = 0x9e3779b9;
  const rand = () => {
    noise ^= noise << 13; noise ^= noise >>> 17; noise ^= noise << 5;
    return (noise >>> 0) / 4294967296;
  };
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < channelCount; c++) {
      const at = 44 + f * blockAlign + c * width;
      const v = pcm.channels[c]![f]!;
      if (format === "float32") view.setFloat32(at, v, true);
      else if (format === "pcm16") {
        const d = Math.round(v * 32767 + rand() - rand());
        view.setInt16(at, Math.max(-32768, Math.min(32767, d)), true);
      } else {
        const d = Math.max(-8388608, Math.min(8388607, Math.round(v * 8388607)));
        view.setUint8(at, d & 0xff);
        view.setUint8(at + 1, (d >> 8) & 0xff);
        view.setInt8(at + 2, d >> 16);
      }
    }
  }
  return bytes;
}

/** The channels' mean: what the analysis reads unless it is asked about the stereo image. */
export function mono(pcm: Pcm): Float32Array {
  const frames = pcm.channels[0]?.length ?? 0;
  if (pcm.channels.length === 1) return pcm.channels[0]!;
  const out = new Float32Array(frames);
  for (const ch of pcm.channels) for (let i = 0; i < frames; i++) out[i] = out[i]! + ch[i]! / pcm.channels.length;
  return out;
}
