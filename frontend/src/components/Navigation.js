export const renderNavigation = (activeTab, onTabSwitch) => {
  const navItems = [
    { id: 'play', icon: '🎮', label: 'Play' },
    { id: 'deposit', icon: '💳', label: 'Deposit' },
    { id: 'wallet', icon: '💰', label: 'Balance' },
    { id: 'withdraw', icon: '🏦', label: 'Withdraw' },
    { id: 'rules', icon: '📖', label: 'Rules' }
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
