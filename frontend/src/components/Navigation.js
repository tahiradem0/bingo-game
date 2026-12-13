const ICONS = {
  play: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/></svg>`,
  deposit: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M2 10h20"/><path d="M6 15h4"/></svg>`,
  wallet: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12V8a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-4"/><path d="M21 12h-5a2 2 0 0 0 0 4h5v-4Z"/></svg>`,
  withdraw: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10 12 4l9 6"/><path d="M5 10v9h14v-9"/><path d="M9 19v-5h6v5"/><path d="M12 2v8"/><path d="m9 6 3-3 3 3"/></svg>`,
  rules: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/><path d="M9 7h7"/><path d="M9 11h5"/></svg>`
};

export const renderNavigation = (activeTab, onTabSwitch) => {
  const navItems = [
    { id: 'play', icon: ICONS.play, label: 'Play' },
    { id: 'deposit', icon: ICONS.deposit, label: 'Deposit' },
    { id: 'wallet', icon: ICONS.wallet, label: 'Balance' },
    { id: 'withdraw', icon: ICONS.withdraw, label: 'Withdraw' },
    { id: 'rules', icon: ICONS.rules, label: 'Rules' }
  ];

  const navHtml = navItems.map(item => `
    <a class="nav-item ${activeTab === item.id ? 'active' : ''}" data-tab="${item.id}">
      <div class="nav-icon">${item.icon}</div>
      <span>${item.label}</span>
    </a>
  `).join('');

  const container = document.createElement('nav');
  container.className = 'bottom-nav';
  container.innerHTML = navHtml;

  container.querySelectorAll('.nav-item').forEach(el => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      onTabSwitch(el.getAttribute('data-tab'));
    });
  });

  return container;
};
