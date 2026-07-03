import { io } from 'socket.io-client';

const SOCKET_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';
export const socket = io(SOCKET_URL);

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
