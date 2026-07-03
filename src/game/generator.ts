export interface BingoCard {
  B: number[];
  I: number[];
  N: (number | 'FREE')[];
  G: number[];
  O: number[];
}

function getRandomNumbers(min: number, max: number, count: number): number[] {
  const nums = new Set<number>();
  while (nums.size < count) {
    nums.add(Math.floor(Math.random() * (max - min + 1)) + min);
  }
  return Array.from(nums);
}

export function generateCard(): BingoCard {
  const b = getRandomNumbers(1, 15, 5);
  const i = getRandomNumbers(16, 30, 5);
  const nNums = getRandomNumbers(31, 45, 4);
  const n: (number | 'FREE')[] = [nNums[0]!, nNums[1]!, 'FREE', nNums[2]!, nNums[3]!];
  const g = getRandomNumbers(46, 60, 5);
  const o = getRandomNumbers(61, 75, 5);

  return { B: b, I: i, N: n, G: g, O: o };
}

export function serializeCard(card: BingoCard): string {
  return JSON.stringify(card);
}

export function generateUniqueCards(count: number): BingoCard[] {
  const cards: BingoCard[] = [];
  const generated = new Set<string>();

  while (cards.length < count) {
    const newCard = generateCard();
    const serialized = serializeCard(newCard);
    
    if (!generated.has(serialized)) {
      generated.add(serialized);
      cards.push(newCard);
    }
  }

  return cards;
}

export function checkBingo(card: BingoCard, drawnNumbers: number[]): boolean {
  const drawn = new Set(drawnNumbers);
  
  // Transform card into a 5x5 boolean matrix representing "marked" state
  const matrix: boolean[][] = [];
  const cols = [card.B, card.I, card.N, card.G, card.O];
  
  for (let row = 0; row < 5; row++) {
    const matrixRow: boolean[] = [];
    for (let col = 0; col < 5; col++) {
      const cell = cols[col]![row];
      if (cell === 'FREE') {
        matrixRow.push(true);
      } else {
        matrixRow.push(drawn.has(cell as number));
      }
    }
    matrix.push(matrixRow);
  }

  // 1. Check Rows
  for (let row = 0; row < 5; row++) {
    if (matrix[row]!.every(cell => cell === true)) return true;
  }

  // 2. Check Columns
  for (let col = 0; col < 5; col++) {
    let colBingo = true;
    for (let row = 0; row < 5; row++) {
      if (!matrix[row]![col]) {
        colBingo = false;
        break;
      }
    }
    if (colBingo) return true;
  }

  // 3. Check Diagonals
  let diag1 = true;
  let diag2 = true;
  for (let i = 0; i < 5; i++) {
    if (!matrix[i]![i]) diag1 = false;
    if (!matrix[i]![4 - i]) diag2 = false;
  }

  if (diag1 || diag2) return true;

  // 4. Check Corners
  if (matrix[0]![0] && matrix[0]![4] && matrix[4]![0] && matrix[4]![4]) {
    return true;
  }

  // Pattern is valid if any row, column, diagonal, or 4-corners is complete
  return false;
}
