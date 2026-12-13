/** Types for models.js (device definitions; docs/devices.md). Only what typed callers import. */
export function validateDevice<T>(device: T, id: string): T;
/** The address of a definition's model: `assets/<file>` beside it for a GLB, or the `.3d.tsx` its `model.file` names. */
export function modelAddress(t: { address: string; model: { file: string } }): string;
