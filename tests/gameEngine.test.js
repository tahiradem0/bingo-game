const test = require('node:test');
const assert = require('node:assert/strict');
const {
  generateCardGrid,
  generateCardGridFor,
  checkBingo,
  findValidBingoClaimCard,
  calculatePlatformFee,
  splitNetPrize
} = require('../dist/gameEngine.js');

const columnRanges = [
  [1, 15],
  [16, 30],
  [31, 45],
  [46, 60],
  [61, 75]
];

test('card generation is deterministic for the same game and card number', () => {
  const first = generateCardGridFor('game-123', 7);
  const second = generateCardGridFor('game-123', 7);
  assert.deepEqual(first, second);
});

test('different card numbers produce different cards', () => {
  const first = generateCardGridFor('game-123', 7);
  const second = generateCardGridFor('game-123', 8);
  assert.notDeepEqual(first, second);
});

test('cards have valid, unique column values and a free center', () => {
  for (let cardNumber = 1; cardNumber <= 50; cardNumber++) {
    const grid = generateCardGridFor(`game-${cardNumber}`, cardNumber);
    assert.equal(grid.length, 5);

    for (let column = 0; column < 5; column++) {
      const [min, max] = columnRanges[column];
      const values = grid.map((row) => row[column]);
      const numbers = values.filter((value) => value !== 0);
      const unique = new Set(numbers);
      assert.equal(unique.size, numbers.length, 'column values must be unique');
      for (const value of numbers) {
        assert.ok(value >= min && value <= max, `${value} must be in ${min}-${max}`);
      }
    }

    assert.equal(grid[2][2], 0, 'center must be the free space');
  }
});

test('checkBingo accepts rows, columns, diagonals and corners', () => {
  const grid = [
    [1, 16, 31, 46, 61],
    [2, 17, 32, 47, 62],
    [3, 18, 0, 48, 63],
    [4, 19, 34, 49, 64],
    [5, 20, 35, 50, 65]
  ];

  assert.equal(checkBingo(grid, [1, 16, 31, 46, 61]), true, 'row');
  assert.equal(checkBingo(grid, [1, 2, 3, 4, 5]), true, 'column');
  assert.equal(checkBingo(grid, [1, 17, 33, 49, 65]), true, 'diagonal');
  assert.equal(checkBingo(grid, [1, 61, 5, 65]), true, 'corners');
});

test('checkBingo rejects an incomplete card', () => {
  const grid = [
    [1, 16, 31, 46, 61],
    [2, 17, 32, 47, 62],
    [3, 18, 0, 48, 63],
    [4, 19, 34, 49, 64],
    [5, 20, 35, 50, 65]
  ];

  assert.equal(checkBingo(grid, [1, 16, 31, 46]), false);
  assert.equal(checkBingo(grid, [1, 2, 3, 4, 20, 61]), false);
});

test('a manual Bingo claim validates only the card the player selected', () => {
  const winningCard = {
    id: 'winning-card',
    gridData: [
      [1, 16, 31, 46, 61],
      [2, 17, 32, 47, 62],
      [3, 18, 0, 48, 63],
      [4, 19, 34, 49, 64],
      [5, 20, 35, 50, 65]
    ],
    isDisqualified: false
  };
  const incompleteCard = {
    ...winningCard,
    id: 'incomplete-card'
  };

  assert.equal(
    findValidBingoClaimCard([winningCard, incompleteCard], 'incomplete-card', [1, 16, 31, 46]),
    null
  );
  assert.equal(
    findValidBingoClaimCard([winningCard, incompleteCard], 'winning-card', [1, 16, 31, 46, 61]),
    winningCard
  );
  assert.equal(
    findValidBingoClaimCard(
      [{ ...winningCard, isDisqualified: true }],
      'winning-card',
      [1, 16, 31, 46, 61]
    ),
    null
  );
});

test('flat fee takes the same amount from every card', () => {
  // 10 cards of 10 ETB, flat 1 ETB per card: house 10, winner 90.
  const fee = calculatePlatformFee({
    pool: 100,
    mode: 'FLAT',
    percent: 50,
    flatPerCard: 1,
    cardCount: 10
  });
  assert.equal(fee, 10);
  assert.deepEqual(splitNetPrize(100, fee, 1), [90]);
});

test('percent fee takes a share of the whole pot', () => {
  // 10 cards of 10 ETB, 50%: house 50, winner 50.
  const fee = calculatePlatformFee({
    pool: 100,
    mode: 'PERCENT',
    percent: 50,
    flatPerCard: 1,
    cardCount: 10
  });
  assert.equal(fee, 50);
  assert.deepEqual(splitNetPrize(100, fee, 1), [50]);
});

test('the fee can never be more than the pot', () => {
  const fee = calculatePlatformFee({
    pool: 5,
    mode: 'FLAT',
    flatPerCard: 10,
    cardCount: 3
  });
  assert.equal(fee, 5);
  assert.deepEqual(splitNetPrize(5, fee, 1), [0]);
});

test('a split pot adds up to the exact net prize', () => {
  const parts = splitNetPrize(100, 10, 3);
  assert.equal(parts.length, 3);
  assert.equal(Math.round(parts.reduce((sum, part) => sum + part, 0) * 100) / 100, 90);
});

test('two valid Bingo claimants split the full prize pool exactly', () => {
  const parts = splitNetPrize(101.01, 0, 2);
  assert.deepEqual(parts, [50.5, 50.51]);
});

test('random generation still works without a seed', () => {
  const grid = generateCardGrid();
  assert.equal(grid[2][2], 0);
  assert.equal(new Set(grid.flat()).size >= 24, true);
});

test('the frontend optimistic card grid matches the server grid', async () => {
  const { pathToFileURL } = require('node:url');
  const path = require('node:path');
  const clientGrid = await import(
    pathToFileURL(path.resolve(__dirname, '../frontend/src/cardGrid.js')).href
  );
  for (const gameId of ['game-123', 'cm4abc999', 'room-round']) {
    for (let cardNumber = 1; cardNumber <= 400; cardNumber += 13) {
      assert.deepEqual(
        clientGrid.generateCardGridFor(gameId, cardNumber),
        generateCardGridFor(gameId, cardNumber)
      );
    }
  }
});
