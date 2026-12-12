import { io } from 'socket.io-client';

const SOCKET_URL =
  import.meta.env.VITE_API_URL || (import.meta.env.DEV ? 'http://localhost:3000' : window.location.origin);

const sessionToken = () => sessionStorage.getItem('AUTH_TOKEN') || '';

export const socket = io(SOCKET_URL, {
  auth: { sessionToken: sessionToken() },
  transports: ['websocket', 'polling'],
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 500,
  reconnectionDelayMax: 5000,
  timeout: 15000
});

// Called once the signed session token exists, so the socket joins the user's
// private room (used for payout notifications).
export const refreshSocketAuth = () => {
  socket.auth = { sessionToken: sessionToken() };
  socket.disconnect().connect();
};

socket.on('connect', () => {
  console.log('Connected to WebSocket server:', socket.id);
});

export const onNumberDrawn = (callback) => {
  socket.on('number_drawn', callback);
};

export const onGameStarted = (callback) => {
  socket.on('game_started', callback);
};

export const onCardPurchased = (callback) => {
  socket.on('card_purchased', callback);
};

export const onGameEnded = (callback) => {
  socket.on('game_ended', callback);
};

export const onPrizePoolUpdated = (callback) => {
  socket.on('prize_pool_updated', callback);
};

export const onGameCountdown = (callback) => {
  socket.on('game_countdown', callback);
};

export const onNewGameWaiting = (callback) => {
  socket.on('new_game_waiting', callback);
};
