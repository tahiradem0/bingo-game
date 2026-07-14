export const renderCallerBoard = (drawnSet) => {
  const letters = ['B', 'I', 'N', 'G', 'O'];
  
  let html = `<div class="caller-board">
    <div class="caller-header">
      ${letters.map(l => `<span>${l}</span>`).join('')}
    </div>
    <div class="caller-grid">`;

  // 15 rows (1-15, 16-30, 31-45, 46-60, 61-75)
  for (let r = 0; r < 15; r++) {
    for (let c = 0; c < 5; c++) {
      const num = c * 15 + r + 1;
      const isDrawn = drawnSet.has(num);
      html += `<div class="caller-cell col-${c} ${isDrawn ? 'called' : ''}" id="caller-cell-${num}">${num}</div>`;
    }
  }

  html += `</div></div>`;
  return html;
};

export const updateCallerBoard = (newNumber) => {
  const cell = document.getElementById(`caller-cell-${newNumber}`);
  if (cell) {
    cell.classList.add('called');
    // Trigger animation
    cell.style.animation = 'none';
    cell.offsetHeight; // trigger reflow
    cell.style.animation = 'pulse 0.5s ease-out';
  }
};
