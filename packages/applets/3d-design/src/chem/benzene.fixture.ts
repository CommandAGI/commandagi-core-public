// BENZENE for the chemistry tests: the D6h geometry (r(CC) 1.397 A, r(CH) 1.084 A), aromatic ring bonds (order 4)
// and C-H bonds. It was old commandagi's sim-core condensed-phase template, kept here as a test fixture when that
// package was deleted (wave G finish, sim).
const DEG = Math.PI / 180;
export const BENZENE = (() => {
  const R = 1.397,
    positions: number[] = [],
    elements: number[] = [],
    bonds: number[] = [],
    bondOrders: number[] = [];
  for (let i = 0; i < 6; i++) {
    const a = i * 60 * DEG;
    positions.push(R * Math.cos(a), R * Math.sin(a), 0);
    elements.push(6);
  }
  for (let i = 0; i < 6; i++) {
    const a = i * 60 * DEG;
    positions.push((R + 1.084) * Math.cos(a), (R + 1.084) * Math.sin(a), 0);
    elements.push(1);
  }
  for (let i = 0; i < 6; i++) {
    bonds.push(i, (i + 1) % 6);
    bondOrders.push(4);
  }
  for (let i = 0; i < 6; i++) {
    bonds.push(i, 6 + i);
    bondOrders.push(1);
  }
  return { name: "benzene", elements, positions, bonds, bondOrders, molarMass: 78.114 };
})();
