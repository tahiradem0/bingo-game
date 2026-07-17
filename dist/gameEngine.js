"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.generateCardGrid = generateCardGrid;
exports.checkBingo = checkBingo;
// Generate 5 random unique numbers in a specific range
function getRandomUniqueNumbers(min, max, count) {
    const nums = new Set();
    while (nums.size < count) {
        nums.add(Math.floor(Math.random() * (max - min + 1)) + min);
    }
    return Array.from(nums);
}
function generateCardGrid() {
    const B = getRandomUniqueNumbers(1, 15, 5);
    const I = getRandomUniqueNumbers(16, 30, 5);
    const N = getRandomUniqueNumbers(31, 45, 5);
    const G = getRandomUniqueNumbers(46, 60, 5);
    const O = getRandomUniqueNumbers(61, 75, 5);
    // Set the center of N to 0 or "FREE"
    N[2] = 0; // 0 represents FREE
    // The matrix will be a 5x5 array (rows x cols)
    const grid = [];
    for (let row = 0; row < 5; row++) {
        grid.push([B[row], I[row], N[row], G[row], O[row]]);
    }
    return grid;
}
function checkBingo(grid, drawnNumbers) {
    const drawn = new Set(drawnNumbers);
    drawn.add(0); // FREE space is always considered drawn
    // Check rows
    for (let r = 0; r < 5; r++) {
        if (grid[r].every(num => drawn.has(num)))
            return true;
    }
    // Check columns
    for (let c = 0; c < 5; c++) {
        let colMatch = true;
        for (let r = 0; r < 5; r++) {
            if (!drawn.has(grid[r][c])) {
                colMatch = false;
                break;
            }
        }
        if (colMatch)
            return true;
    }
    // Check diagonals
    let diag1Match = true;
    let diag2Match = true;
    for (let i = 0; i < 5; i++) {
        if (!drawn.has(grid[i][i]))
            diag1Match = false;
        if (!drawn.has(grid[i][4 - i]))
            diag2Match = false;
    }
    if (diag1Match || diag2Match)
        return true;
    // Check 4 corners
    const cornersMatch = drawn.has(grid[0][0]) &&
        drawn.has(grid[0][4]) &&
        drawn.has(grid[4][0]) &&
        drawn.has(grid[4][4]);
    if (cornersMatch)
        return true;
    return false;
}
//# sourceMappingURL=gameEngine.js.map