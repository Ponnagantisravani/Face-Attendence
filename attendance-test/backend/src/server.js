const { env, validateRuntimeEnv } = require('./config/env');
const { closePool } = require('./config/db');
const { createApp } = require('./app');

validateRuntimeEnv();

const app = createApp();
const server = app.listen(env.port, '0.0.0.0', () => {
  console.log(`[attendance-test-api] Listening on http://0.0.0.0:${env.port} (${env.nodeEnv})`);
});

async function shutdown(signal) {
  console.log(`[attendance-test-api] Received ${signal}, shutting down gracefully...`);
  server.close(async () => {
    await closePool();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
