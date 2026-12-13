# @commandagi/units

Units as **numbers** on an SI base, so compound units compose by ordinary arithmetic.

```ts
import { m, km, h, N, deg, kg, to } from "@commandagi/units";

const height = 1.2 * m; // 1.2
const speed = (5 * km) / h; // 1.3888…  metres per second
const torque = 2.5 * N * m; // 2.5      newton-metres
const angle = 90 * deg; // 1.5707…  radians

to(speed, km / h); // 5 — the exact inverse of multiplying
```

## Why numbers

JavaScript has no operator overloading. With unit **objects**, `km / h` is `NaN`; with a `Quantity`
class it has to become `km.per(h)`. Numbers are the only design under which `km / h` is an expression
at all — and they cost nothing at runtime.

**What that gives up, stated plainly: dimensional checking.** A length and a mass are both `number`,
so `cube({ height: 5 * kg })` compiles, and no runtime check can catch it either — a bare number
carries no dimension. That is a deliberate trade:

- The error that actually costs people work is a **scale** error — a value entered in millimetres and
  read as metres. It is silent, it is off by 1000, and in CAD or robotics it is catastrophic. There is
  only ever one base here, so it cannot arise.
- Dimension confusion is rarer and usually obvious in the result.

## Base units

SI without exception — metre, kilogram, second, ampere, kelvin, mole, candela — plus the radian.
Every constant is "how many base units is one of these", so multiplying is always right.

A domain that stores something else converts at **its** boundary: a 3D document stores millimetres, so the
3D binding multiplies by 1000 on the way in. One base, converted once, at a stated edge.

## Temperature is a conversion, not a scale factor

`20 °C` is not `20 ×` anything, so there is no `celsius` constant — it would be silently wrong in
exactly the way this package exists to prevent. Use `fromCelsius` / `toCelsius` /
`fromFahrenheit` / `toFahrenheit`.

MIT © CommandAGI
