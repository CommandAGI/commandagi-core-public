// The studio's render worker: the stems of frozen parts and the WAV export, off the page's thread and off the audio
// thread. scripts/workbench/bundle.mjs builds it to dist-apps/music/render.js, a file of the page's own origin as
// the Content-Security-Policy asks. The export reads the voice separation model (music/separation/, loaded at its
// first read) as the studio's audio thread does.
import type { VoiceModel } from "@commandagi/audio-core";
import { RenderJobs, type ToWorker } from "./renderJobs";

const scope = self as unknown as { location: Location; postMessage(message: unknown, transfer?: Transferable[]): void; onmessage: ((event: MessageEvent<ToWorker>) => void) | null };
let loaded: Promise<VoiceModel> | null = null;
async function loadVoiceModel(): Promise<VoiceModel> {
  const modName = "@commandagi/separation-model/web";
  let webVoiceModel: ((baseUrl: string) => Promise<VoiceModel>) | undefined;
  try {
    ({ webVoiceModel } = await import(/* @vite-ignore */ modName));
  } catch (cause) {
    throw new Error(
      "Stem separation requires the optional @commandagi/separation-model/web package, which is not installed in this build.",
      { cause },
    );
  }
  if (typeof webVoiceModel !== "function") {
    throw new Error("Optional package @commandagi/separation-model/web does not export webVoiceModel.");
  }
  return webVoiceModel(new URL("separation/", scope.location.href).href);
}
const model: VoiceModel = async (magnitudes, frames) => (await (loaded ??= loadVoiceModel()))(magnitudes, frames);
const jobs = new RenderJobs((message, transfer) => scope.postMessage(message, (transfer ?? []) as Transferable[]), undefined, model);
scope.onmessage = (event) => void jobs.receive(event.data);
