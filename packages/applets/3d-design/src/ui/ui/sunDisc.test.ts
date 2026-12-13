// The sun's disc (./sunDisc): the disc sends the beam, and the aureole is the aerosol's forward lobe.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAtmosphere } from "@commandagi/3d-core/atmosphere";
import { AUREOLE_DEG, LIMB_U, SUN_RADIUS_RAD, aerosolTowardSun, discCentreOverBeam, forwardLobe } from "./sunDisc";

test("the limb-darkened disc sends the beam's irradiance", () => {
  // Rings of the disc: radiance × solid angle, summed.
  let sum = 0;
  const n = 4000, L0 = discCentreOverBeam();
  for (let i = 0; i < n; i++) {
    const r = ((i + 0.5) / n) * SUN_RADIUS_RAD, mu = Math.sqrt(1 - (r / SUN_RADIUS_RAD) ** 2);
    sum += L0 * (1 - LIMB_U * (1 - mu)) * 2 * Math.PI * r * (SUN_RADIUS_RAD / n);
  }
  assert.ok(Math.abs(sum - 1) < 1e-3, `the disc's light over the beam: ${sum.toFixed(5)}`);
  assert.ok(Math.abs((SUN_RADIUS_RAD * 180) / Math.PI - 0.2666) < 0.0005, "0.2666° at 1 AU");
  // A beam of 100 klx is a disc of about 1.6 Gcd/m² (the sun's own is 1.6 to 2.0 above the air).
  assert.ok(100_000 * L0 > 1.4e9 && 100_000 * L0 < 2.2e9, `${(100_000 * L0).toExponential(2)} cd/m²`);
});

test("the phase function is a share of the sphere, and the aerosol's depth grows as the sun sinks", () => {
  let sum = 0;
  const n = 200_000;
  for (let i = 0; i < n; i++) {
    const th = ((i + 0.5) / n) * Math.PI;
    sum += forwardLobe(Math.cos(th)) * 2 * Math.PI * Math.sin(th) * (Math.PI / n);
  }
  assert.ok(Math.abs(sum - 1) < 2e-3, `over the sphere: ${sum.toFixed(4)}`);
  assert.ok(forwardLobe(1) > 4 * forwardLobe(Math.cos((AUREOLE_DEG * Math.PI) / 180)), "several times brighter at the sun than at the aureole's edge");
  const atm = buildAtmosphere();
  const high = aerosolTowardSun(atm, 0, Math.sin((60 * Math.PI) / 180)), low = aerosolTowardSun(atm, 0, Math.sin((2 * Math.PI) / 180));
  assert.ok(high > 0.03 && high < 0.3, `at 60°: ${high.toFixed(3)}`);
  assert.ok(low > 5 * high, `at 2°: ${low.toFixed(2)}`);
  assert.equal(aerosolTowardSun(atm, 0, -0.2), 0, "none through the ground");
});
