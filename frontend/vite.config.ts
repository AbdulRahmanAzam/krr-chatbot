import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the Rust server (cargo run --bin server) runs on 8787; /api is proxied to it.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true } },
  },
});
