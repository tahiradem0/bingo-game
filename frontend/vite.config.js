import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    allowedHosts: true // Allows localtunnel to connect without being blocked
  }
});
