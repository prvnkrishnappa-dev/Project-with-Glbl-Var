/**
 * @fileoverview Global API Key authentication middleware  (v10 — NEW)
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The REST API previously had no caller authentication.  Any client that could
 * reach the server could read, write, update and delete actors with no
 * credential.  This middleware closes that gap with a stateless bearer-key
 * scheme that is compatible with API gateways, Postman, and automated clients.
 *
 * HOW IT WORKS
 * ------------
 * Callers include the API key in every request:
 *   X-API-Key: <your-key>
 *
 * The expected key is read from config.apiKey (sourced from API_KEY env var,
 * validated by config/env.js at startup).  Mismatched or absent keys receive
 * 401 UNAUTHORIZED; valid keys pass through to the next middleware.
 *
 * SECURITY DESIGN
 * ---------------
 * • crypto.timingSafeEqual — prevents timing-based key enumeration.
 * • Key padded to equal length before comparison — length itself cannot leak.
 * • Raw key NEVER logged or included in any response body.
 * • In production, API_KEY must be >= 32 characters (Joi enforcement in env.js).
 * • Empty / whitespace-only keys are rejected before comparison.
 *
 * PUBLIC PATHS
 * ------------
 * /actuator/health, /actuator/health/live, /actuator/health/ready are
 * bypassed so Kubernetes liveness/readiness probes and AWS ALB health checks
 * work without credentials.  Add further paths to PUBLIC_PATHS as needed.
 *
 * REGISTRATION IN app.js
 * ----------------------
 *   const apiKeyAuth = require('./middleware/api-key');
 *   // Must come AFTER requestId (needs correlationId) and BEFORE routes:
 *   app.use(apiKeyAuth);
 *
 * @module middleware/api-key
 */

'use strict';

const crypto = require('crypto');
const config = require('../config/env');
const logger = require('../config/logger');

/**
 * Routes that bypass API key authentication.
 * Extend this set for metrics endpoints, webhooks with their own auth, etc.
 * @type {ReadonlySet<string>}
 */
const PUBLIC_PATHS = new Set([
  '/actuator/health',
  '/actuator/health/live',
  '/actuator/health/ready',
]);

/**
 * Constant-time string comparison to prevent timing-based key enumeration.
 *
 * crypto.timingSafeEqual requires buffers of equal byte length.  We pad both
 * sides to the longer length so:
 *   (a) the comparison always takes the same number of cycles, and
 *   (b) a shorter-than-expected key cannot be detected by measuring response
 *       time.
 * The original-length check (bufA.length === bufB.length) is performed AFTER
 * the constant-time comparison so it does not short-circuit early.
 *
 * @param {string} a  - supplied value
 * @param {string} b  - expected value (config.apiKey)
 * @returns {boolean}
 */
function timingSafeEqual(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  const len  = Math.max(bufA.length, bufB.length);
  const padA = Buffer.concat([bufA, Buffer.alloc(len - bufA.length)]);
  const padB = Buffer.concat([bufB, Buffer.alloc(len - bufB.length)]);
  return crypto.timingSafeEqual(padA, padB) && bufA.length === bufB.length;
}

/**
 * Express middleware — enforce global API key on all non-public routes.
 *
 * The middleware must be registered AFTER the requestId middleware so that
 * res.locals.correlationId is available for log lines and error bodies.
 *
 * @param {import('express').Request}      req
 * @param {import('express').Response}     res
 * @param {import('express').NextFunction} next
 */
function apiKeyAuth(req, res, next) {
  // ── Pass through infrastructure health-check paths ─────────────────────────
  if (PUBLIC_PATHS.has(req.path)) return next();

  const correlationId = res.locals.correlationId || 'unknown';
  const supplied      = req.headers['x-api-key'];

  // ── Missing or empty header ────────────────────────────────────────────────
  if (!supplied || typeof supplied !== 'string' || supplied.trim() === '') {
    logger.warn('API key missing', {
      correlationId,
      method:  req.method,
      path:    req.path,
      // intentionally no 'supplied' field — no key to redact but keep log clean
    });
    return res.status(401).json({
      error:     'UNAUTHORIZED',
      message:   'X-API-Key header is required',
      requestId: correlationId,
    });
  }

  // ── Key present but incorrect — constant-time comparison ──────────────────
  if (!timingSafeEqual(supplied, config.apiKey)) {
    logger.warn('API key invalid', {
      correlationId,
      method:   req.method,
      path:     req.path,
      hint:     'key mismatch — check API_KEY env var',
      supplied: '[redacted]',   // never log the actual value
    });
    return res.status(401).json({
      error:     'UNAUTHORIZED',
      message:   'Invalid API key',
      requestId: correlationId,
    });
  }

  // ── Authenticated ──────────────────────────────────────────────────────────
  return next();
}

module.exports = apiKeyAuth;

// Named exports for targeted unit testing
module.exports.PUBLIC_PATHS    = PUBLIC_PATHS;
module.exports.timingSafeEqual = timingSafeEqual;
