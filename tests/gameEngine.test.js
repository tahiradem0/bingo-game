const test = require('node:test');
const assert = require('node:assert/strict');
const { generateCardGrid, generateCardGridFor, checkBingo } = require('../dist/gameEngine.js');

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

test('random generation still works without a seed', () => {
  const grid = generateCardGrid();
  assert.equal(grid[2][2], 0);
  assert.equal(new Set(grid.flat()).size >= 24, true);
});
