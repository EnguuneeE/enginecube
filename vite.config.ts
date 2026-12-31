import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    proxy: {
      '/api/account': 'http://127.0.0.1:8787',
      '/ranked': { target: 'ws://127.0.0.1:8787', ws: true },
      '/presence': { target: 'ws://127.0.0.1:8787', ws: true },
    },
  },
});
