// Bingo card generation and validation.
//
// Cards are generated deterministically from a seed so that the card a player
// The grid a card purchase is exactly the card bought: in production the seed
// is the game id plus the card number, which nobody can predict before the
// round is created.

function xmur3(seed: string): () => number {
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

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRandom(seed?: string): () => number {
  if (!seed) return Math.random;
  return mulberry32(xmur3(seed)());
}

function range(min: number, max: number): number[] {
  return Array.from({ length: max - min + 1 }, (_, index) => min + index);
}

function shuffle<T>(values: T[], random: () => number): T[] {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = result[i]!;
    result[i] = result[j]!;
    result[j] = tmp;
  }
  return result;
}

function column(min: number, max: number, random: () => number): number[] {
  return shuffle(range(min, max), random).slice(0, 5);
}

/**
 * Generate a standard 5x5 bingo card (B/I/N/G/O columns). The center of N is 0,
 * which represents the free space.
 */
export function generateCardGrid(seed?: string): number[][] {
  const random = makeRandom(seed);
  const B = column(1, 15, random);
  const I = column(16, 30, random);
  const N = column(31, 45, random);
  const G = column(46, 60, random);
  const O = column(61, 75, random);

  N[2] = 0; // free space

  const grid: number[][] = [];
  for (let row = 0; row < 5; row++) {
    grid.push([B[row]!, I[row]!, N[row]!, G[row]!, O[row]!]);
  }
  return grid;
}

/** The grid a card purchase creates for a given game + card number. */
export function generateCardGridFor(gameId: string, cardNumber: number): number[][] {
  return generateCardGrid(`${gameId}:${cardNumber}`);
}

export function checkBingo(grid: number[][], drawnNumbers: number[]): boolean {
  const drawn = new Set(drawnNumbers);
  drawn.add(0); // FREE space is always considered drawn

  for (let r = 0; r < 5; r++) {
    if (grid[r]!.every((num) => drawn.has(num))) return true;
  }

  for (let c = 0; c < 5; c++) {
    let colMatch = true;
    for (let r = 0; r < 5; r++) {
      if (!drawn.has(grid[r]![c]!)) {
        colMatch = false;
        break;
      }
    }
    if (colMatch) return true;
  }

  let diag1Match = true;
  let diag2Match = true;
  for (let i = 0; i < 5; i++) {
    if (!drawn.has(grid[i]![i]!)) diag1Match = false;
    if (!drawn.has(grid[i]![4 - i]!)) diag2Match = false;
  }
  if (diag1Match || diag2Match) return true;

  return (
    drawn.has(grid[0]![0]!) &&
    drawn.has(grid[0]![4]!) &&
    drawn.has(grid[4]![0]!) &&
    drawn.has(grid[4]![4]!)
  );
}

export function findValidBingoClaimCard<T extends {
  id: string;
  gridData: number[][];
  isDisqualified: boolean;
}>(
  cards: T[],
  cardId: string,
  drawnNumbers: number[]
): T | null {
  const card = cards.find((candidate) => candidate.id === cardId);
  if (!card || card.isDisqualified || !checkBingo(card.gridData, drawnNumbers)) return null;
  return card;
}

/**
 * Split the pot in cents, so the payouts always add up to the exact net prize.
 * The last winner gets the leftover cent(s).
 */
/**
 * Split an amount in cents, so the parts always add up to the exact amount.
 * The last winner gets the leftover cent(s).
 */
export function splitAmount(amount: number, winnerCount: number): number[] {
  if (winnerCount <= 0) return [];
  const cents = Math.max(0, Math.round(amount * 100));
  const base = Math.floor(cents / winnerCount);
  const remainder = cents - base * winnerCount;
  return Array.from({ length: winnerCount }, (_, index) =>
    (base + (index === winnerCount - 1 ? remainder : 0)) / 100
  );
}

export type PlatformFeeMode = 'PERCENT' | 'FLAT';

/**
 * The house fee for one round.
 * PERCENT: a share of the round pot.
 * FLAT: a fixed ETB amount for each card sold in the round.
 * The fee is never more than the pot itself.
 */
export function calculatePlatformFee(options: {
  pool: number;
  mode?: string | null;
  percent?: number | null;
  flatPerCard?: number | null;
  cardCount: number;
}): number {
  const poolCents = Math.max(0, Math.round(Number(options.pool || 0) * 100));
  const mode = String(options.mode || 'PERCENT').toUpperCase() === 'FLAT' ? 'FLAT' : 'PERCENT';

  let feeCents = 0;
  if (mode === 'FLAT') {
    const flatCents = Math.max(0, Math.round(Number(options.flatPerCard || 0) * 100));
    feeCents = flatCents * Math.max(0, Math.floor(Number(options.cardCount || 0)));
  } else {
    const pct = Math.min(100, Math.max(0, Number(options.percent || 0)));
    feeCents = Math.round((poolCents * pct) / 100);
  }

  return Math.min(poolCents, Math.max(0, feeCents)) / 100;
}

/** Split the pot after the house fee was taken out. */
export function splitNetPrize(pool: number, platformFee: number, winnerCount: number): number[] {
  const net = Math.max(0, Math.round(Number(pool || 0) * 100) - Math.round(Number(platformFee || 0) * 100));
  return splitAmount(net / 100, winnerCount);
}

export function splitPrizePool(pool: number, feePct: number, winnerCount: number): number[] {
  if (winnerCount <= 0) return [];
  const netCents = Math.round(pool * (1 - feePct / 100) * 100);
  const baseCents = Math.floor(netCents / winnerCount);
  const remainder = netCents - baseCents * winnerCount;
  return Array.from({ length: winnerCount }, (_, index) =>
    (baseCents + (index === winnerCount - 1 ? remainder : 0)) / 100
  );
}
