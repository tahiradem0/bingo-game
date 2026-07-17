import axios from 'axios';

// Get Telegram initData
const tg = window.Telegram?.WebApp;
const telegramId = tg?.initDataUnsafe?.user?.id?.toString() || '123456789'; // Mock ID for testing if outside TG
const telegramInitData = tg?.initData || '';

const BACKEND_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';
const API_BASE_URL = `${BACKEND_URL}/api`;

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'x-telegram-id': telegramId,
    'x-telegram-init-data': telegramInitData
  }
});

api.interceptors.request.use((config) => {
  const adminSecret = localStorage.getItem('ADMIN_SECRET');
  if (adminSecret) {
    config.headers['x-admin-secret'] = adminSecret;
  }
  return config;
});

export const getUser = async () => {
  const { data } = await api.get('/user/wallet');
  return data;
};

export const getTransactions = async () => {
  const { data } = await api.get('/user/transactions');
  return data;
};

export const syncUser = async () => {
  const userData = {
    telegramId,
    username: tg?.initDataUnsafe?.user?.username || 'TestUser',
    firstName: tg?.initDataUnsafe?.user?.first_name || 'Test',
    lastName: tg?.initDataUnsafe?.user?.last_name || 'User'
  };
  const { data } = await api.post('/user/sync', userData);
  return data;
};

export const getCurrentGame = async () => {
  const { data } = await api.get('/game/current');
  return data;
};

export const getTakenCards = async () => {
  const { data } = await api.get('/game/current/cards');
  return data;
};

export const buyCard = async (cardNumber) => {
  const { data } = await api.post('/game/buy-card', { cardNumber });
  return data;
};

export const callBingo = async () => {
  const { data } = await api.post('/game/bingo');
  return data;
};

export const previewCard = async (cardNumber) => {
  const { data } = await api.post('/game/preview-card', { cardNumber });
  return data;
};

export const deposit = async (amount, phoneNumber) => {
  const returnUrl = window.location.href;
  const { data } = await api.post('/wallet/deposit', { amount, phoneNumber, returnUrl });
  return data;
};

export const withdraw = async (amount) => {
  const { data } = await api.post('/wallet/withdraw', { amount });
  return data;
};

export const verifyDeposit = async (txRef) => {
  const { data } = await api.get(`/wallet/verify/${txRef}`);
  return data;
};

export default api;
