// Bingo cards are generated deterministically on the server from
// `${gameId}:${cardNumber}` so the client can show a card the moment it is
// tapped, before the purchase request comes back. Keep these helpers in exact
// sync with src/gameEngine.ts.

function xmur3(seed) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}

function mulberry32(seed) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRandom(seed) {
  if (!seed) return Math.random;
  return mulberry32(xmur3(seed)());
}

function range(min, max) {
  return Array.from({ length: max - min + 1 }, (_, index) => min + index);
}

function shuffle(values, random) {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }
  return result;
}

function column(min, max, random) {
  return shuffle(range(min, max), random).slice(0, 5);
}

export function generateCardGrid(seed) {
  const random = makeRandom(seed);
  const B = column(1, 15, random);
  const I = column(16, 30, random);
  const N = column(31, 45, random);
  const G = column(46, 60, random);
  const O = column(61, 75, random);

  N[2] = 0; // free space

  const grid = [];
  for (let row = 0; row < 5; row++) {
    grid.push([B[row], I[row], N[row], G[row], O[row]]);
  }
  return grid;
}

export function generateCardGridFor(gameId, cardNumber) {
  return generateCardGrid(`${gameId}:${cardNumber}`);
}
