// The schematic mode's SUBSTRATE half: the sheet pitch, and the binding law. Domain-neutral by
// construction — nothing here knows about nets, pins, units, copper or electricity, which all live
// in `@commandagi/app-eda` over this. See ./binding.ts's header for why the split is here.

export * from "./grid.js";
export * from "./binding.js";
export * from "./host.js";
