const ICONS = {
  play: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 11h4"/><path d="M8 9v4"/><path d="M15 12h.01"/><path d="M18 10h.01"/><rect x="2" y="6" width="20" height="12" rx="5"/></svg>`,
  history: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>`,
  wallet: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18"/><path d="M7 15h3"/></svg>`,
  profile: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>`
};

export const renderNavigation = (activeTab, onTabSwitch) => {
  const navItems = [
    { id: 'play', icon: ICONS.play, label: 'Game' },
    { id: 'history', icon: ICONS.history, label: 'History' },
    { id: 'wallet', icon: ICONS.wallet, label: 'Wallet' },
    { id: 'profile', icon: ICONS.profile, label: 'Profile' }
  ];

  // Deposit and Withdraw screens live inside Wallet; keep Wallet highlighted.
  const navActive = activeTab === 'deposit' || activeTab === 'withdraw' ? 'wallet' : activeTab;

  const navHtml = navItems
    .map(
      (item) => `
    <a class="nav-item ${navActive === item.id ? 'active' : ''}" data-tab="${item.id}">
      <div class="nav-icon">${item.icon}</div>
      <span>${item.label}</span>
    </a>
  `
    )
    .join('');

  const container = document.createElement('nav');
  container.className = 'bottom-nav';
  container.innerHTML = navHtml;

  container.querySelectorAll('.nav-item').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      onTabSwitch(el.getAttribute('data-tab'));
    });
  });

  return container;
};
