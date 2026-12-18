import axios from 'axios';

// Read Telegram state at request time: the WebApp object can populate initData
// slightly after the module is evaluated, and stale capture caused 401s.
const getTelegramWebApp = () => window.Telegram?.WebApp;
const getTelegramId = () => getTelegramWebApp()?.initDataUnsafe?.user?.id?.toString() || '123456789';
const getInitData = () => getTelegramWebApp()?.initData || '';

// The bot Play buttons add ?auth=<signed token>. Store it as the session token
// and remove it from the address bar. This lets the Mini App sign in even when
// the Telegram client opens the link without passing initData.
let usedUrlAuth = false;
try {
  const params = new URLSearchParams(window.location.search);
  const urlToken = params.get('auth');
  if (urlToken) {
    sessionStorage.setItem('AUTH_TOKEN', urlToken);
    usedUrlAuth = true;
    params.delete('auth');
    const rest = params.toString();
    const nextUrl = `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`;
    window.history.replaceState({}, document.title, nextUrl);
  }
} catch {
  // Private browsing can block storage; initData auth still works.
}

export const hasUrlAuth = () => usedUrlAuth;

const BACKEND_URL =
  import.meta.env.VITE_API_URL || (import.meta.env.DEV ? 'http://localhost:3000' : window.location.origin);
const API_BASE_URL = `${BACKEND_URL}/api`;

export const getApiBaseUrl = () => API_BASE_URL;

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 20000
});

let sessionPromise = null;
let initDataWaitedAt = 0;

// Some Telegram clients fill initData a few moments after the page loads.
// Wait briefly before giving up so a normal Mini App launch still signs in.
const waitForInitData = async (timeoutMs = 2500) => {
  if (getInitData()) return true;
  if (Date.now() - initDataWaitedAt < 3000) return false;
  initDataWaitedAt = Date.now();
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (getInitData()) return true;
  }
  return false;
};

// Exchange Telegram initData for a signed session token. The token keeps the
// app authenticated after initData becomes older than the server's max age.
const ensureSession = async () => {
  if (sessionStorage.getItem('AUTH_TOKEN')) return;
  const initData = await waitForInitData();
  if (!initData) return;
  if (!sessionPromise) {
    sessionPromise = axios
      .post(
        `${API_BASE_URL}/auth/session`,
        {},
        {
          headers: {
            'x-telegram-id': getTelegramId(),
            'x-telegram-init-data': initData
          },
          timeout: 15000
        }
      )
      .then(({ data }) => {
        if (data?.token) sessionStorage.setItem('AUTH_TOKEN', data.token);
      })
      .catch(() => undefined)
      .finally(() => {
        sessionPromise = null;
      });
  }
  return sessionPromise;
};

api.interceptors.request.use(async (config) => {
  await ensureSession();
  const authToken = sessionStorage.getItem('AUTH_TOKEN');
  if (authToken) config.headers['x-session-token'] = authToken;
  const adminToken = sessionStorage.getItem('ADMIN_TOKEN');
  if (adminToken) config.headers['x-admin-token'] = adminToken;
  config.headers['x-telegram-id'] = getTelegramId();
  config.headers['x-telegram-init-data'] = getInitData();
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;
    const url = original?.url || '';

    if (error.response?.status === 401 && url.includes('/admin/') && !url.includes('/admin/login')) {
      // Admin session expired. Drop it so the dashboard returns to the login screen.
      sessionStorage.removeItem('ADMIN_TOKEN');
      window.dispatchEvent(new Event('admin-session-expired'));
      throw error;
    }

    if (
      error.response?.status === 401 &&
      original &&
      !original._authRetried &&
      !url.includes('/admin/login')
    ) {
      original._authRetried = true;
      sessionStorage.removeItem('AUTH_TOKEN');
      await ensureSession();
      return api(original);
    }
    throw error;
  }
);

// Centralised error message extraction used by components and admin.
export const errorMessage = (error, fallback = 'Something went wrong. Please try again.') =>
  error?.response?.data?.error || error?.response?.data?.message || error?.message || fallback;

export const getUser = async () => {
  const { data } = await api.get('/user/wallet');
  return data;
};

export const getTransactions = async () => {
  const { data } = await api.get('/user/transactions');
  return data;
};

export const syncUser = async () => {
  // Only send fields we actually have. Sending placeholder values would
  // overwrite a real profile when the request is authenticated by a session
  // token (which has no Telegram profile attached).
  const tgUser = getTelegramWebApp()?.initDataUnsafe?.user;
  const userData = {};
  if (tgUser?.username) userData.username = tgUser.username;
  if (tgUser?.first_name) userData.firstName = tgUser.first_name;
  if (tgUser?.last_name) userData.lastName = tgUser.last_name;

  // Referral links arrive either through the Telegram start payload or ?ref=.
  const startParam = getTelegramWebApp()?.initDataUnsafe?.start_param;
  const urlRef = new URLSearchParams(window.location.search).get('ref');
  if (startParam) userData.startParam = startParam;
  else if (urlRef) userData.referralCode = urlRef;

  const { data } = await api.post('/user/sync', userData);
  return data;
};

let configCache = null;
let configFetchedAt = 0;

export const getConfig = async (force = false) => {
  if (!force && configCache && Date.now() - configFetchedAt < 60_000) return configCache;
  const { data } = await api.get('/config');
  configCache = data;
  configFetchedAt = Date.now();
  return data;
};

export const getRooms = async () => {
  const { data } = await api.get('/game/rooms');
  return data;
};

export const getCurrentGame = async (roomId) => {
  const { data } = await api.get('/game/current', { params: roomId ? { roomId } : {} });
  return data;
};

export const getTakenCards = async (roomId) => {
  const { data } = await api.get('/game/current/cards', { params: roomId ? { roomId } : {} });
  return data;
};

export const buyCard = async (cardNumber, roomId) => {
  const { data } = await api.post('/game/buy-card', { cardNumber, roomId });
  return data;
};

export const cancelCards = async (roomId) => {
  const { data } = await api.post('/game/cancel-cards', { roomId });
  return data;
};

export const cancelCard = async (cardNumber, roomId) => {
  const { data } = await api.post('/game/cancel-card', { cardNumber, roomId });
  return data;
};

export const callBingo = async (cardId) => {
  const { data } = await api.post('/game/bingo', cardId ? { cardId } : {});
  return data;
};

export const getWinners = async () => {
  const { data } = await api.get('/game/winners');
  return data;
};

export const getRecentWinners = async () => {
  const { data } = await api.get('/game/recent-winners');
  return data;
};

export const getStreak = async () => {
  const { data } = await api.get('/user/streak');
  return data;
};

export const claimStreak = async () => {
  const { data } = await api.post('/user/streak/claim');
  return data;
};

export const getReferral = async () => {
  const { data } = await api.get('/user/referral');
  return data;
};

export const deposit = async (amount, phoneNumber, proof = {}) => {
  // The backend falls back to MINI_APP_URL for the return URL. This avoids
  // returning users to a browser tab that has no Telegram session.
  // In manual mode, proof carries the transaction number and link, or an
  // optional screenshot when the payment app did not send an SMS.
  const { image, ...rest } = proof;
  if (image) {
    const form = new FormData();
    form.append('amount', String(amount));
    form.append('phoneNumber', phoneNumber);
    Object.entries(rest).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') form.append(key, String(value));
    });
    form.append('proofImage', image, image.name || 'receipt.png');
    const { data } = await api.post('/wallet/deposit', form);
    return data;
  }
  const { data } = await api.post('/wallet/deposit', { amount, phoneNumber, ...proof });
  return data;
};

export const verifyDeposit = async (txRef) => {
  const { data } = await api.get(`/wallet/verify/${encodeURIComponent(txRef)}`);
  return data;
};

export const withdraw = async (amount, phoneNumber, fullName) => {
  const { data } = await api.post('/wallet/withdraw', { amount, phoneNumber, fullName });
  return data;
};

export const getWithdrawals = async () => {
  const { data } = await api.get('/wallet/withdrawals');
  return data;
};

// ── Admin ────────────────────────────────────────────────────────────────────

export const adminLogin = async (password) => {
  const { data } = await api.post('/admin/login', { password });
  if (data?.token) sessionStorage.setItem('ADMIN_TOKEN', data.token);
  return data;
};

export const adminLogout = () => {
  sessionStorage.removeItem('ADMIN_TOKEN');
};

export const getAdminStats = async () => {
  const { data } = await api.get('/admin/stats');
  return data;
};

export const getAdminReferrals = async () => {
  const { data } = await api.get('/admin/referrals');
  return data;
};

export const getAdminPayouts = async (status = 'PENDING') => {
  const { data } = await api.get(`/admin/payouts?status=${encodeURIComponent(status)}`);
  return data;
};

export const approvePayout = async (id, telebirrRef = '') => {
  const { data } = await api.post(`/admin/payouts/${encodeURIComponent(id)}/approve`, { telebirrRef });
  return data;
};

export const rejectPayout = async (id) => {
  const { data } = await api.post(`/admin/payouts/${encodeURIComponent(id)}/reject`);
  return data;
};

export const getAdminVerifications = async (status = 'PENDING') => {
  const { data } = await api.get(`/admin/verifications?status=${encodeURIComponent(status)}`);
  return data;
};

export const approveVerification = async (id, payload = {}) => {
  const { data } = await api.post(`/admin/verifications/${encodeURIComponent(id)}/approve`, payload);
  return data;
};

export const rejectVerification = async (id, reason) => {
  const { data } = await api.post(`/admin/verifications/${encodeURIComponent(id)}/reject`, { reason });
  return data;
};

export const recheckVerification = async (id) => {
  const { data } = await api.post(`/admin/verifications/${encodeURIComponent(id)}/recheck`);
  return data;
};

export default api;
