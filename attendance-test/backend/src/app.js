const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { env } = require('./config/env');
const { checkDbHealth } = require('./config/db');
const { PostgresUserProvider } = require('./interfaces/userProvider');
const { AttendanceRepository } = require('./modules/attendance/attendanceRepository');
const { AttendanceService } = require('./modules/attendance/attendanceService');
const { createAuthRouter } = require('./modules/auth/routes');
const { createAttendanceRouter } = require('./modules/attendance/routes');
const { createDemoRouter } = require('./modules/demo/routes');

function createApp({ userProvider, attendanceRepository, attendanceService, config } = {}) {
  const app = express();
  const resolvedConfig = config || env;

  const resolvedUserProvider = userProvider || new PostgresUserProvider();
  const resolvedAttendanceRepo = attendanceRepository || new AttendanceRepository();
  const resolvedAttendanceService =
    attendanceService ||
    new AttendanceService({
      userProvider: resolvedUserProvider,
      repository: resolvedAttendanceRepo,
      config: resolvedConfig,
    });

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'", ...resolvedConfig.corsOrigins.filter(o => o !== '*')],
        },
      },
    })
  );
  app.use(
    cors({
      origin(origin, callback) {
        const loopbackAlias =
          origin === 'http://127.0.0.1:5173' && resolvedConfig.corsOrigins.includes('http://localhost:5173');
        if (
          !origin ||
          resolvedConfig.corsOrigins.includes('*') ||
          resolvedConfig.corsOrigins.includes(origin) ||
          loopbackAlias
        ) {
          return callback(null, true);
        }
        return callback(new Error(`CORS origin not allowed: ${origin}`));
      },
      credentials: true,
    })
  );

  // Keep payload limit small — embeddings are ~2 KB JSON; no photos accepted
  app.use(express.json({ limit: '64kb' }));

  app.get('/health', async (req, res) => {
    try {
      const dbOk = await checkDbHealth();
      return res.json({ status: 'ok', database: dbOk ? 'connected' : 'degraded', timestamp: new Date().toISOString() });
    } catch (err) {
      return res.status(503).json({ status: 'error', database: 'disconnected', message: err.message });
    }
  });

  app.use(
    '/api/auth',
    createAuthRouter({
      userProvider: resolvedUserProvider,
      attendanceRepository: resolvedAttendanceRepo,
      config: resolvedConfig,
    })
  );

  app.use(
    '/api/attendance',
    createAttendanceRouter({
      attendanceService: resolvedAttendanceService,
    })
  );

  // Strictly mount /api/demo ONLY in development mode — impossible to call in production!
  if (resolvedConfig.nodeEnv === 'development') {
    app.use(
      '/api/demo',
      createDemoRouter({
        attendanceService: resolvedAttendanceService,
      })
    );
  }

  // Serve production Faculty Website from backend/public when built
  const publicDir = path.resolve(__dirname, '../public');
  const indexHtmlPath = path.join(publicDir, 'index.html');
  if (fs.existsSync(indexHtmlPath)) {
    app.use(express.static(publicDir));
    app.get(/^(?!\/api(?:\/|$)|\/health(?:\/|$)).*/, (req, res) => {
      res.sendFile(indexHtmlPath);
    });
  }

  app.use((req, res) => {
    res.status(404).json({ error: 'Endpoint not found.' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    if (status >= 500) {
      console.error('[API Error]', err);
    }
    if (err.retryAfterSeconds) {
      res.set('Retry-After', String(err.retryAfterSeconds));
    }
    res.status(status).json({
      error: err.message || 'Internal server error',
      ...(err.code ? { code: err.code } : {}),
      ...(err.retryAfterSeconds ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
    });
  });

  return app;
}

module.exports = { createApp };
