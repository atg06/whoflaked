// Small, dependency-free seeded PRNG (mulberry32) so every shuffle that
// whoflaked chooses can be reproduced from the seed printed in the report.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A seed that fits every runner: Jest accepts -2^31..2^31-1, Vitest and pytest any int. */
export function randomSeed() {
  return Math.floor(Math.random() * 2_000_000_000) + 1;
}

export function seedStream(base) {
  const rnd = mulberry32(base);
  return () => Math.floor(rnd() * 2_000_000_000) + 1;
}
