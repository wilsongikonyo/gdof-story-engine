import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Dev server only: forward API calls to the local Worker (`wrangler dev`).
    // Has no effect on `npm run build`.
    proxy: {
      '/api': 'http://127.0.0.1:8787',
    },
  },
});
