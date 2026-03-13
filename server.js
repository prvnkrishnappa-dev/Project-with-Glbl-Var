/**
 * @fileoverview Server bootstrap  (v10)
 *
 * Changes from v9:
 *
 *   FIX V10-SRV-1 — Startup log no longer hardcodes version: '6.0.0'.
 *     config.version now reads from package.json at module load time
 *     (added in config/env.js FIX V10-ENV-3).
 *
 * Carries forward all v9 / v6 fixes:
 *   - process.on handlers at module scope (not inside start())
 *   - keepAliveTimeout 65 s / headersTimeout 66 s for AWS ALB
 *   - Connection Map + socket.destroy() for graceful drain
 *   - Hard-timeout forceExit with unref()
 *   - exit(1) on dirty DB close
 */

'use strict';

const app                                  = require('./app');
const { verifyConnection, closeSequelize } = require('./config/database');
const config                               = require('./config/env');
const logger                               = require('./config/logger');

// ── Process-level error guards (module scope) ─────────────────────────────────
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled Promise rejection — exiting', { reason: String(reason) });
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception — exiting', { error: err.message, stack: err.stack });
  process.exit(1);
});

// ── Keep-alive tuning for AWS ALB ─────────────────────────────────────────────
const KEEP_ALIVE_TIMEOUT_MS = 65_000;
const HEADERS_TIMEOUT_MS    = 66_000;

// ── Bootstrap ─────────────────────────────────────────────────────────────────

async function start() {
  // FIX V10-SRV-1: version from config (package.json), not a hardcoded string
  logger.info('Starting Sakila REST API', {
    version: config.version,
    env:     config.nodeEnv,
  });

  await verifyConnection();

  const server = app.listen(config.port, () => {
    logger.info('Server listening', { port: config.port });
  });

  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout   = HEADERS_TIMEOUT_MS;

  // ── Graceful shutdown ──────────────────────────────────────────────────────
  const connections = new Map();
  server.on('connection', (socket) => {
    connections.set(socket, socket);
    socket.once('close', () => connections.delete(socket));
  });

  async function shutdown(signal) {
    logger.info(`${signal} received — beginning graceful shutdown`);

    const forceExit = setTimeout(() => {
      logger.error(`Shutdown timed out after ${config.shutdownTimeoutMs} ms — forcing exit`);
      process.exit(1);
    }, config.shutdownTimeoutMs);
    forceExit.unref();

    server.close(async () => {
      logger.info('HTTP server closed — draining DB pool');

      let dbCloseError = false;
      try {
        await closeSequelize();
      } catch (err) {
        logger.error('Error closing DB pool', { error: err.message });
        dbCloseError = true;
      }

      clearTimeout(forceExit);
      logger.info('Shutdown complete');
      process.exit(dbCloseError ? 1 : 0);
    });

    for (const socket of connections.values()) {
      socket.destroy();
    }
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT',  () => shutdown('SIGINT'));
}

// ── Entry point ───────────────────────────────────────────────────────────────

start().catch((err) => {
  console.error('[FATAL] Server failed to start:', err.message);
  process.exit(1);
});
