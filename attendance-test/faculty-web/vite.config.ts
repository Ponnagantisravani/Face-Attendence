import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'dev-only-faceapi-models',
      // configureServer ONLY runs in `vite` dev mode — never included in production builds!
      configureServer(server) {
        const modelsDir = path.resolve(__dirname, 'node_modules/@vladmandic/face-api/model');
        server.middlewares.use('/demo-models', (req, res, next) => {
          const cleanUrl = (req.url || '').split('?')[0].replace(/^\/+/, '');
          if (!cleanUrl || cleanUrl.includes('..')) {
            return next();
          }
          const filePath = path.join(modelsDir, cleanUrl);
          if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
            res.statusCode = 404;
            res.end('Model file not found');
            return;
          }
          if (filePath.endsWith('.json')) {
            res.setHeader('Content-Type', 'application/json');
          } else {
            res.setHeader('Content-Type', 'application/octet-stream');
          }
          fs.createReadStream(filePath).pipe(res);
        });
      },
    },
  ],
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
});
