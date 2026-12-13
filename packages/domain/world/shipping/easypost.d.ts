/** Types for easypost.js (docs/shipping.md § EasyPost): the readers the api worker uses beside the runner. */
import type { TrackEvent } from '../shipping.js';
/** A tracker as EasyPost sends it (an answer, or a webhook's `result`), read as the interface's tracking. */
export function trackAnswer(body: unknown): { carrier: string; trackingNumber: string; status: string; events: TrackEvent[]; deliveryDate?: string; trackerId?: string };
declare const provider: Record<string, unknown>;
export default provider;
