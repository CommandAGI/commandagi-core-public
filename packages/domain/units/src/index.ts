// UNITS — quantities as NUMBERS, on an SI base.
//
// ## The one design decision, and what it costs
//
// Every unit here is a plain `number`: the scale factor that converts it to its SI base. So a quantity
// is written by MULTIPLYING, and compound units fall out of ordinary arithmetic:
//
//     const height = 1.2 * m;        // 1.2
//     const speed  = 5 * km / h;     // 1.3888…  (metres per second, correct)
//     const torque = 2.5 * N * m;    // 2.5      (newton-metres, correct)
//     const angle  = 90 * deg;       // 1.5707…  (radians, correct)
//
// JavaScript has no operator overloading, so this is the ONLY design under which `km / h` is an
// expression at all — with unit OBJECTS it is `NaN`, and with a `Quantity` class it has to become
// `km.per(h)`. Numbers buy the notation, and they buy it at zero runtime cost.
//
// **What is given up, stated plainly: dimensional checking.** A length and a mass are both `number`,
// so `cube({ height: 5 * kg })` compiles, and it also cannot be caught at runtime — a bare number
// carries no dimension either way. This is a real loss, taken deliberately:
//
//   - The error that actually costs people work is a SCALE error — a value entered in millimetres and
//     read as metres. It is silent, it is off by 1000, and in CAD or robotics it is catastrophic. That
//     is exactly the error this design eliminates, because there is only ever one base.
//   - Dimension confusion (a mass where a length belongs) is rarer and usually obvious in the result.
//
// The alternative that gets both is a tagged template (`` q`5 m/s` ``), since TypeScript can parse a
// unit string at the type level. It costs the `*` notation and needs method-based arithmetic. It is
// recorded in `notes/decisions/2026-08-27-the-authoring-sdk-is-generated-from-the-op-registries.md`
// should the loss ever bite.
//
// ## Base units
//
// SI, without exception: **metre, kilogram, second, ampere, kelvin, mole, candela**, plus the radian
// for angle. Every value in this module is "how many base units is one of these", so multiplying is
// always right and there is never a second base to keep in step.
//
// A domain whose own storage unit differs converts at ITS boundary and not here — a 3D document stores
// millimetres, so a 3D binding multiplies by 1000 on the way in. One base, converted once, at a stated
// edge, is the whole point.

// ─── Length (base: metre) ─────────────────────────────────────────────────────
export const m = 1;
export const km = 1000;
export const cm = 0.01;
export const mm = 0.001;
export const um = 1e-6;
export const nm = 1e-9;
/** International inch — exactly 25.4 mm since 1959. */
export const inch = 0.0254;
export const ft = 0.3048;
export const yd = 0.9144;
export const mi = 1609.344;
/** Nautical mile. */
export const nmi = 1852;

// ─── Mass (base: kilogram) ────────────────────────────────────────────────────
export const kg = 1;
export const g = 0.001;
export const mg = 1e-6;
export const tonne = 1000;
/** International avoirdupois pound — exactly 0.45359237 kg. */
export const lb = 0.45359237;
/** Ounce — a pound / 16. */
export const oz = 0.45359237 / 16;

// ─── Time (base: second) ──────────────────────────────────────────────────────
export const s = 1;
export const ms = 0.001;
export const us = 1e-6;
export const min = 60;
export const h = 3600;
export const day = 86400;
/** A week. Deliberately no month or year: neither has a fixed number of seconds, so a scale factor
 *  would be a lie. Calendar arithmetic belongs in `@commandagi/time`, which knows about dates. */
export const week = 604800;

// ─── Angle (base: radian) ─────────────────────────────────────────────────────
export const rad = 1;
export const deg = Math.PI / 180;
/** A full turn — often the clearest way to say a rotation. */
export const turn = 2 * Math.PI;

// ─── Derived mechanical units ─────────────────────────────────────────────────
// Written as products and quotients of the bases, so the definitions ARE the dimensional analysis and
// a reader can check them by eye.

/** Newton — kg·m/s². */
export const N = (kg * m) / (s * s);
export const kN = 1000 * N;
/** Pascal — N/m². */
export const Pa = N / (m * m);
export const kPa = 1000 * Pa;
export const MPa = 1e6 * Pa;
/** Bar — exactly 100 kPa. */
export const bar = 1e5 * Pa;
/** Standard atmosphere. */
export const atm = 101325 * Pa;
/** Pounds per square inch. */
export const psi = (lb * 9.80665) / (inch * inch);
/** Joule — N·m. Identical in magnitude to a newton-metre of torque, and different in meaning: this is
 *  energy. Numbers cannot tell them apart, which is the trade this module makes. */
export const J = N * m;
export const kJ = 1000 * J;
/** Watt — J/s. */
export const W = J / s;
export const kW = 1000 * W;
export const MW = 1e6 * W;
/** Revolutions per minute, as an ANGULAR RATE in rad/s. */
export const rpm = turn / min;
/** Hertz — 1/s. */
export const Hz = 1 / s;
export const kHz = 1000 * Hz;
export const MHz = 1e6 * Hz;
export const GHz = 1e9 * Hz;

// ─── Electrical (base: ampere, and volts derived) ─────────────────────────────
export const A = 1;
export const mA = 0.001;
export const V = W / A;
export const mV = 0.001 * V;
export const ohm = V / A;
export const F = 1; // farad — C/V, and coulomb = A·s, so this is 1 in base units
export const Ah = A * h;
export const mAh = mA * h;
export const Wh = W * h;
export const kWh = 1000 * Wh;

// ─── Temperature ──────────────────────────────────────────────────────────────
/** Kelvin. The only temperature unit expressible as a scale factor. */
export const K = 1;
/**
 * Celsius and Fahrenheit are deliberately ABSENT as constants, and that is not an omission.
 *
 * They are affine, not linear — 20 °C is not 20 × something — so `20 * celsius` would be silently
 * wrong in exactly the way this module exists to prevent. Use {@link fromCelsius} /
 * {@link fromFahrenheit}, which are honest about being conversions rather than scale factors.
 */
export function fromCelsius(c: number): number {
  return c + 273.15;
}
export function toCelsius(kelvin: number): number {
  return kelvin - 273.15;
}
export function fromFahrenheit(f: number): number {
  return (f - 32) / 1.8 + 273.15;
}
export function toFahrenheit(kelvin: number): number {
  return (kelvin - 273.15) * 1.8 + 32;
}

// ─── Area and volume ──────────────────────────────────────────────────────────
export const L = 0.001 * (m * m * m);
export const mL = 0.001 * L;
/** US liquid gallon. */
export const gal = 3.785411784 * L;
export const hectare = 1e4 * (m * m);
export const acre = 4046.8564224 * (m * m);

// ─── Reading a value back out ─────────────────────────────────────────────────

/**
 * Convert a base-unit value INTO some unit — the exact inverse of multiplying by it.
 *
 * ```ts
 * const speed = 5 * km / h;    // stored as 1.3888… m/s
 * to(speed, km / h);           // 5
 * ```
 *
 * Symmetric with construction on purpose: you multiply to store and divide to read, so there is no
 * second conversion table anywhere and no way for the two directions to disagree.
 */
export function to(value: number, unit: number): number {
  return value / unit;
}

/**
 * Format a base-unit value in some unit, with a label.
 *
 * The `label` is passed rather than derived, because a scale factor genuinely does not know its own
 * name — `1000` is a kilometre, a tonne, and a kilojoule per joule. Inventing a lookup would be a
 * second table that could disagree with the constants above.
 */
export function format(value: number, unit: number, label: string, digits = 3): string {
  const n = to(value, unit);
  const rounded = Number.isInteger(n) ? String(n) : n.toFixed(digits).replace(/\.?0+$/, "");
  return `${rounded} ${label}`;
}
