export const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
  );

const TOAST_ICONS = {
  success:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  error:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  warning:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v4M12 17h.01M10.3 3.9 2.6 17a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/></svg>',
  info:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5h.01"/></svg>'
};

const TOAST_TITLES = {
  success: 'Done',
  error: 'Not completed',
  warning: 'Heads up',
  info: 'Please wait'
};

const MAX_TOASTS = 3;

// Small card notification. Keeps the old showToast(message, type) signature.
export const showToast = (message, type = 'info', options = {}) => {
  const kind = ['success', 'error', 'warning', 'info'].includes(type) ? type : 'info';

  let container = document.getElementById('notifications');
  if (!container) {
    container = document.createElement('div');
    container.id = 'notifications';
    container.className = 'notifications';
    container.setAttribute('aria-live', 'polite');
    document.body.appendChild(container);
  }

  // Do not let old toasts pile up over the screen.
  while (container.children.length >= MAX_TOASTS) {
    container.firstElementChild?.remove();
  }

  const text = String(message ?? '');
  const duration = Math.max(
    2500,
    Number(options.duration) || (text.length > 90 ? 6500 : 4000)
  );

  const toast = document.createElement('div');
  toast.className = `toast ${kind} toast-${kind}`;
  toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  toast.style.setProperty('--toast-duration', `${duration}ms`);

  const icon = document.createElement('span');
  icon.className = 'toast-icon';
  icon.innerHTML = TOAST_ICONS[kind] || TOAST_ICONS.info;

  const body = document.createElement('div');
  body.className = 'toast-body';

  const title = document.createElement('span');
  title.className = 'toast-title';
  title.textContent =
    options.title ||
    (kind === 'info' && /check/i.test(text) ? 'Checking payment' : null) ||
    TOAST_TITLES[kind] ||
    TOAST_TITLES.info;

  const textNode = document.createElement('span');
  textNode.className = 'toast-text';
  textNode.textContent = text;

  body.append(title, textNode);

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', 'Close');
  close.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

  const bar = document.createElement('span');
  bar.className = 'toast-progress';
  bar.setAttribute('aria-hidden', 'true');

  toast.append(icon, body, close, bar);
  container.appendChild(toast);

  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    toast.classList.add('leaving');
    setTimeout(() => toast.remove(), 220);
  };

  close.addEventListener('click', remove);
  const timer = setTimeout(remove, duration);
  toast.addEventListener('click', (event) => {
    if (event.target.closest('.toast-close')) {
      clearTimeout(timer);
    }
  });

  return toast;
};
