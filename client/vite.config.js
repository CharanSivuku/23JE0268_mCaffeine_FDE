import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development, /api is proxied to the local Express server (npm run dev:api).
// In production on Vercel, /api is served by the serverless function on the same origin.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: `http://localhost:${process.env.API_PORT || 3001}`,
        // Tell the API which host the browser actually used, so its same-origin
        // check compares Origin (localhost:5173) with that host, not with :3001.
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            proxyReq.setHeader('x-forwarded-host', req.headers.host);
          });
        },
      },
    },
  },
});
