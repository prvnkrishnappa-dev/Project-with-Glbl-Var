/**
 * @fileoverview Type-safe configuration management  (v10)
 *
 * Changes from v9:
 *
 *   FIX V10-ENV-1 — API_KEY env var (global API key) added to the Joi schema.
 *     In production: required, min 32 characters, must not be a placeholder.
 *     In development/test: optional, defaults to 'dev-api-key-not-for-production'.
 *     The validated value is exposed as config.apiKey and consumed by the new
 *     middleware/api-key.js.
 *
 *   FIX V10-ENV-2 — DB_SSL was read in config/database.js via config.db.ssl
 *     but was never declared in the Joi schema.  The raw process.env string
 *     ('true' / 'false') was passed through without type conversion, so
 *     config.db.ssl was always a string — never a boolean.  Added
 *     DB_SSL: Joi.boolean().truthy('true').falsy('false').default(false)
 *     and exposed it in the db sub-object.
 *
 *   FIX V10-ENV-3 — SERVER_VERSION constant added.  server.js previously
 *     hardcoded version: '6.0.0' in the startup log, which diverged from
 *     package.json's '7.0.0'.  The version is now read from package.json
 *     at module load time and surfaced via config.version.
 *
 * Carries forward all v9 fixes (A1–A10).
 */

'use strict';

require('dotenv').config({ override: false });

const path = require('path');
const Joi  = require('joi');

// ── Read package version once at module load ──────────────────────────────────
/** @type {string} */
const PKG_VERSION = (() => {
  try {
    return require(path.join(__dirname, '..', 'package.json')).version || 'unknown';
  } catch {
    return 'unknown';
  }
})();

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Validate that origin is a proper http(s) URL (no wildcard).
 * @param {string} origin
 * @returns {boolean}
 */
function isValidOrigin(origin) {
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Parse and validate a comma-separated CORS origin string.
 * FIX A8: throws TypeError on any invalid origin found at build-time.
 *
 * @param {string} raw
 * @returns {false|string|string[]}
 */
function parseOrigins(raw) {
  if (!raw || !raw.trim()) return false;
  const parts   = raw.split(',').map(s => s.trim()).filter(Boolean);
  const invalid = parts.filter(o => !isValidOrigin(o));
  if (invalid.length > 0) {
    throw new TypeError(
      `CORS_ORIGIN contains invalid origin(s): ${invalid.join(', ')}`,
    );
  }
  return parts.length === 1 ? parts[0] : parts;
}

// ── Local-DB hostname detection (FIX A10) ─────────────────────────────────────
const LOCAL_DB_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

// ── Joi schema ────────────────────────────────────────────────────────────────

const schema = Joi.object({

  // ── Application ────────────────────────────────────────────────────────────
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),

  PORT: Joi.number().integer().min(1).max(65535).default(8080),

  // ── Global API Key (FIX V10-ENV-1 — NEW) ───────────────────────────────────
  //
  // In production: required, min 32 chars, must not be a well-known placeholder.
  // In dev/test:   optional, defaults to a clearly-labelled non-secret value.
  //
  // Minimum 32-character requirement in production ensures brute-force is
  // computationally infeasible (≥ 128 bits of entropy for random hex keys).
  API_KEY: Joi.alternatives().conditional('NODE_ENV', {
    is:   'production',
    then: Joi.string()
      .min(32)
      .invalid(
        'undefined', 'null', 'secret', 'changeme',
        'dev-api-key-not-for-production',
        'test-api-key-not-for-production',
        'your-api-key-here',
      )
      .required()
      .messages({
        'string.min':   'API_KEY must be at least 32 characters in production',
        'any.required': 'API_KEY is required in production',
        'any.invalid':  'API_KEY must not be a placeholder value',
      }),
    otherwise: Joi.string()
      .min(1)
      .invalid('undefined', 'null')
      .default('dev-api-key-not-for-production')
      .messages({
        'any.invalid': 'API_KEY must not be the literal string "undefined" or "null"',
      }),
  }),

  // ── Database ────────────────────────────────────────────────────────────────
  DB_HOST:     Joi.string().hostname().default('localhost'),
  DB_PORT:     Joi.number().integer().min(1).max(65535).default(3306),
  DB_NAME:     Joi.string().min(1).default('sakila'),
  DB_USER:     Joi.string().min(1).default('root'),

  // FIX A1 (v5): clean conditional branch for production vs non-production.
  DB_PASSWORD: Joi.alternatives().conditional('NODE_ENV', {
    is:   'production',
    then: Joi.string()
      .min(8)
      .invalid('undefined', 'null', 'password', 'changeme', 'secret')
      .required()
      .messages({
        'string.min':   'DB_PASSWORD must be at least 8 characters in production',
        'any.required': 'DB_PASSWORD is required in production',
        'any.invalid':  'DB_PASSWORD must not be a placeholder value',
      }),
    otherwise: Joi.string()
      .allow('')
      .invalid('undefined', 'null')
      .default('')
      .messages({
        'any.invalid': 'DB_PASSWORD must not be the literal string "undefined" or "null"',
      }),
  }),

  // FIX V10-ENV-2 — DB_SSL declared in schema (was previously missing)
  DB_SSL: Joi.boolean().truthy('true').falsy('false').default(false),

  DB_POOL_MAX:        Joi.number().integer().min(1).max(100).default(10),
  DB_POOL_MIN:        Joi.number().integer().min(0).default(2),
  DB_POOL_ACQUIRE_MS: Joi.number().integer().positive().default(30000),
  DB_POOL_IDLE_MS:    Joi.number().integer().positive().default(10000),

  DB_CONNECT_RETRIES:  Joi.number().integer().min(1).max(20).default(5),
  DB_CONNECT_RETRY_MS: Joi.number().integer().positive().default(2000),

  // ── Security ────────────────────────────────────────────────────────────────
  CORS_ORIGIN: Joi.string()
    .allow('')
    .default('')
    .custom((value, helpers) => {
      if (!value || !value.trim()) return value;
      const origins = value.split(',').map(s => s.trim()).filter(Boolean);
      const invalid = origins.filter(o => !isValidOrigin(o));
      if (invalid.length > 0) return helpers.error('any.invalid');
      return value;
    })
    .messages({
      'any.invalid':
        'CORS_ORIGIN must be empty or a comma-separated list of valid http/https URLs',
    }),

  // FIX A7: explicit min(1) makes zero/negative values a hard validation error
  RATE_LIMIT_READ_WINDOW_MS:  Joi.number().integer().min(1).default(60000),
  RATE_LIMIT_READ_MAX:        Joi.number().integer().min(1).default(300),
  RATE_LIMIT_WRITE_WINDOW_MS: Joi.number().integer().min(1).default(60000),
  RATE_LIMIT_WRITE_MAX:       Joi.number().integer().min(1).default(60),

  // ── Observability ──────────────────────────────────────────────────────────
  LOG_LEVEL: Joi.string()
    .valid('error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly')
    .default('http'),

  // ── Shutdown ────────────────────────────────────────────────────────────────
  SHUTDOWN_TIMEOUT_MS: Joi.number().integer().min(1).default(10000),

})
  // FIX A9: cross-field constraint — DB_POOL_MIN must not exceed DB_POOL_MAX
  .custom((obj, helpers) => {
    if (obj.DB_POOL_MIN > obj.DB_POOL_MAX) {
      return helpers.error('any.invalid', {
        message: `DB_POOL_MIN (${obj.DB_POOL_MIN}) must be ≤ DB_POOL_MAX (${obj.DB_POOL_MAX})`,
      });
    }
    return obj;
  })
  .unknown(true);

// ── Validate — fail hard on startup if config is invalid ─────────────────────

const { error, value: env } = schema.validate(process.env, {
  abortEarly:   false,
  convert:      true,
  stripUnknown: false,
});

if (error) {
  const details = error.details.map(d => `  • ${d.message}`).join('\n');
  console.error(`\n[FATAL] Configuration validation failed:\n${details}\n`);
  process.exit(1);
}

// ── Runtime NODE_ENV safety warning (FIX A10: Set-based lookup) ──────────────
if (!LOCAL_DB_HOSTS.has(env.DB_HOST) && env.NODE_ENV !== 'production') {
  console.warn(
    `\n[WARN] NODE_ENV="${env.NODE_ENV}" but DB_HOST="${env.DB_HOST}" ` +
    `looks like a remote database.\n` +
    `      Set NODE_ENV=production to activate production safeguards.\n`,
  );
}

// ── Typedefs (JSDoc) ─────────────────────────────────────────────────────────

/**
 * @typedef {Object} DbPoolConfig
 * @property {number} max
 * @property {number} min
 * @property {number} acquire
 * @property {number} idle
 */

/**
 * @typedef {Object} DbRetryConfig
 * @property {number} maxAttempts
 * @property {number} initialDelayMs
 */

/**
 * @typedef {Object} DbConfig
 * @property {string}        host
 * @property {number}        port
 * @property {string}        name
 * @property {string}        user
 * @property {string}        password
 * @property {boolean}       ssl       - FIX V10-ENV-2: now a proper boolean
 * @property {DbPoolConfig}  pool
 * @property {DbRetryConfig} retry
 */

/**
 * @typedef {Object} AppConfig
 * @property {'development'|'production'|'test'} nodeEnv
 * @property {number}  port
 * @property {string}  version     - FIX V10-ENV-3: read from package.json
 * @property {string}  apiKey      - FIX V10-ENV-1: global API key
 * @property {boolean} isProduction
 * @property {boolean} isDevelopment
 * @property {boolean} isTest
 * @property {DbConfig} db
 * @property {{ origin: false|string|string[] }} cors
 * @property {{ read: {windowMs:number,max:number}, write: {windowMs:number,max:number} }} rateLimit
 * @property {string}  logLevel
 * @property {number}  shutdownTimeoutMs
 */

// ── Build frozen config object ────────────────────────────────────────────────

/** @type {Readonly<AppConfig>} */
const config = Object.freeze({
  nodeEnv:       env.NODE_ENV,
  port:          env.PORT,
  version:       PKG_VERSION,                    // FIX V10-ENV-3
  apiKey:        env.API_KEY,                    // FIX V10-ENV-1
  isProduction:  env.NODE_ENV === 'production',
  isDevelopment: env.NODE_ENV === 'development',
  isTest:        env.NODE_ENV === 'test',

  db: Object.freeze({
    host:     env.DB_HOST,
    port:     env.DB_PORT,
    name:     env.DB_NAME,
    user:     env.DB_USER,
    password: env.DB_PASSWORD,
    ssl:      env.DB_SSL,                        // FIX V10-ENV-2: boolean
    pool: Object.freeze({
      max:     env.DB_POOL_MAX,
      min:     env.DB_POOL_MIN,
      acquire: env.DB_POOL_ACQUIRE_MS,
      idle:    env.DB_POOL_IDLE_MS,
    }),
    retry: Object.freeze({
      maxAttempts:    env.DB_CONNECT_RETRIES,
      initialDelayMs: env.DB_CONNECT_RETRY_MS,
    }),
  }),

  cors: Object.freeze({
    origin: parseOrigins(env.CORS_ORIGIN),
  }),

  rateLimit: Object.freeze({
    read: Object.freeze({
      windowMs: env.RATE_LIMIT_READ_WINDOW_MS,
      max:      env.RATE_LIMIT_READ_MAX,
    }),
    write: Object.freeze({
      windowMs: env.RATE_LIMIT_WRITE_WINDOW_MS,
      max:      env.RATE_LIMIT_WRITE_MAX,
    }),
  }),

  logLevel:          env.LOG_LEVEL,
  shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
});

/**
 * @returns {Readonly<AppConfig>}
 */
function getConfig() {
  return config;
}

module.exports        = config;
module.exports.getConfig = getConfig;
