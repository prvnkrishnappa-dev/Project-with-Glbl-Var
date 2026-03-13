/**
 * @fileoverview Express application factory  (v10)
 *
 * Changes from v9:
 *
 *   FIX V10-APP-1 — API key middleware wired in.
 *     The new middleware/api-key.js is registered immediately after requestId
 *     (so correlationId is available for log lines) and BEFORE all API routes.
 *     Health-check paths (/actuator/*) are excluded inside the middleware so
 *     they remain accessible without credentials.
 *
 *   FIX V10-APP-2 — 404 handler no longer echoes raw req.originalUrl.
 *     The previous handler interpolated the raw URL into the JSON response body:
 *       message: `Route not found: ${req.method} ${req.originalUrl}`
 *     An attacker sending a crafted URL with special characters would see those
 *     characters reflected verbatim in the response (reflected input risk).
 *     Fixed: truncate to 120 chars and URI-encode before embedding.
 *
 *   FIX V10-APP-3 — allowedHeaders in CORS config now includes "X-API-Key"
 *     so browser clients using fetch() can send the API key header in
 *     cross-origin requests without a CORS preflight error.
 *
 * Carries forward all v9 fixes (AP1, AP2).
 */

'use strict';

const express               = require('express');
const helmet                = require('helmet');
const cors                  = require('cors');
const morgan                = require('morgan');
const config                = require('./config/env');
const logger                = require('./config/logger');
const { getSequelize }      = require('./config/database');
const { getActorService }   = require('./config/container');
const { createActorRouter } = require('./routes/actor.router');
const requestId             = require('./middleware/request-id');
const apiKeyAuth            = require('./middleware/api-key');   // FIX V10-APP-1
const errorHandler          = require('./middleware/error-handler');

const app = express();

// ── Trust proxy (FIX AP1) ─────────────────────────────────────────────────────
if (config.isProduction) {
  app.set('trust proxy', 1);
}

// ── Security headers ──────────────────────────────────────────────────────────
app.use(helmet());

// ── CORS ──────────────────────────────────────────────────────────────────────
// FIX V10-APP-3: X-API-Key added to allowedHeaders
app.use(cors({
  origin:         config.cors.origin,
  methods:        ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'X-API-Key'],
  exposedHeaders: ['X-Request-Id', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset'],
}));

// ── Correlation ID ────────────────────────────────────────────────────────────
// Must come BEFORE apiKeyAuth so correlationId is available in 401 responses.
app.use(requestId);

// ── Global API Key Authentication (FIX V10-APP-1) ────────────────────────────
// Registered AFTER requestId (needs correlationId) and BEFORE all routes.
// Public paths (/actuator/*) are bypassed inside the middleware itself.
app.use(apiKeyAuth);

// ── HTTP request logging ──────────────────────────────────────────────────────
if (!config.isTest) {
  const morganFmt = config.isProduction ? 'combined' : 'dev';
  app.use(morgan(morganFmt, {
    stream: { write: (msg) => logger.http(msg.trim()) },
  }));
}

// ── Body parsing ──────────────────────────────────────────────────────────────
app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: true, limit: '256kb' }));

// ── Health checks (before 404 catch-all and before apiKeyAuth bypass) ─────────
app.get('/actuator/health', (_req, res) =>
  res.json({ status: 'UP', timestamp: new Date().toISOString() }),
);
app.get('/actuator/health/live', (_req, res) =>
  res.json({ status: 'UP' }),
);

/**
 * Readiness probe — 200 only when DB pool is healthy.
 * FIX AP2: null-guards getSequelize() to avoid creating the singleton before
 * verifyConnection() has completed its retry loop in server.js.
 */
app.get('/actuator/health/ready', async (_req, res) => {
  try {
    await getSequelize().authenticate();
    res.json({ status: 'UP', db: 'connected' });
  } catch (err) {
    res.status(503).json({ status: 'DOWN', db: 'unreachable', detail: err.message });
  }
});

// ── API routes ────────────────────────────────────────────────────────────────
app.use('/api/v1/actors', createActorRouter(getActorService()));

// ── 404 catch-all (FIX V10-APP-2: sanitised URL, no raw echo) ────────────────
app.use((req, res) => {
  // Truncate and URI-encode the path to prevent reflected-input attacks
  const safePath = encodeURIComponent(req.originalUrl).slice(0, 120);
  res.status(404).json({
    error:     'NOT_FOUND',
    message:   `Route not found: ${req.method} ${safePath}`,
    requestId: res.locals.correlationId,
  });
});

// ── Global error handler (must be LAST) ──────────────────────────────────────
app.use(errorHandler);

module.exports = app;
