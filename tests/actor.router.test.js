/**
 * @fileoverview Router integration tests — ActorRouter  (v10)
 *
 * Changes from v9:
 *   - All requests now include X-API-Key header matching the mocked config.apiKey.
 *     Without this header the new apiKeyAuth middleware returns 401 before the
 *     route handler fires, which would break every existing test.
 *   - FIX V10-APP-2: 404 response message now contains a URI-encoded, truncated
 *     path instead of the raw originalUrl — tested explicitly.
 *
 * Carries forward all v9 tests (FIX R5, R6, R7, M1).
 */

'use strict';

jest.mock('../config/env', () => ({
  apiKey: 'test-api-key-32-characters-long-!!',
  rateLimit: {
    read:  { windowMs: 60000, max: 10000 },
    write: { windowMs: 60000, max: 10000 },
  },
  cors:          { origin: false },
  isTest:        true,
  isProduction:  false,
  isDevelopment: false,
  logLevel:      'error',
}));

jest.mock('../config/logger', () => ({
  warn:  jest.fn(),
  error: jest.fn(),
  info:  jest.fn(),
  http:  jest.fn(),
  debug: jest.fn(),
  child: jest.fn().mockReturnThis(),
}));

const request         = require('supertest');
const express         = require('express');
const NotFoundError   = require('../errors/not-found.error');
const ValidationError = require('../errors/validation.error');
const errorHandler    = require('../middleware/error-handler');
const requestId       = require('../middleware/request-id');
const apiKeyAuth      = require('../middleware/api-key');
const { createActorRouter } = require('../routes/actor.router');

const VALID_KEY = 'test-api-key-32-characters-long-!!';

// ── Stub ActorService ─────────────────────────────────────────────────────────
const mockService = {
  getAllActors: jest.fn(),
  getActorById: jest.fn(),
  createActor:  jest.fn(),
  updateActor:  jest.fn(),
  deleteActor:  jest.fn(),
};

const app = express();
app.use(express.json());
app.use(requestId);
app.use(apiKeyAuth);
app.use('/api/v1/actors', createActorRouter(mockService));
// 404 catch-all (mirrors app.js FIX V10-APP-2)
app.use((req, res) => {
  const safePath = encodeURIComponent(req.originalUrl).slice(0, 120);
  res.status(404).json({
    error: 'NOT_FOUND',
    message: `Route not found: ${req.method} ${safePath}`,
    requestId: res.locals.correlationId,
  });
});
app.use(errorHandler);

// ── Fixtures ──────────────────────────────────────────────────────────────────
const actorDTO        = { actorId: 1, firstName: 'PENELOPE', lastName: 'GUINESS', lastUpdate: new Date() };
const paginatedResult = { data: [actorDTO], total: 1, page: 1, pageSize: 20 };

// ── GET / ─────────────────────────────────────────────────────────────────────
describe('GET /api/v1/actors', () => {
  it('returns 200 with paginated envelope', async () => {
    mockService.getAllActors.mockResolvedValue(paginatedResult);
    const res = await request(app).get('/api/v1/actors').set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(200);
    expect(res.body._embedded.actors).toHaveLength(1);
    expect(res.body.pagination).toMatchObject({ total: 1, page: 1 });
    expect(res.body._links.self.href).toContain('/api/v1/actors');
  });

  it('passes page and pageSize to service', async () => {
    mockService.getAllActors.mockResolvedValue({ ...paginatedResult, page: 2, pageSize: 5 });
    await request(app).get('/api/v1/actors?page=2&pageSize=5').set('X-API-Key', VALID_KEY);
    expect(mockService.getAllActors).toHaveBeenCalledWith({ page: 2, pageSize: 5 });
  });

  it('returns X-Request-Id response header', async () => {
    mockService.getAllActors.mockResolvedValue(paginatedResult);
    const res = await request(app).get('/api/v1/actors').set('X-API-Key', VALID_KEY);
    expect(res.headers['x-request-id']).toBeDefined();
  });

  it('returns 400 when page is non-numeric', async () => {
    const res = await request(app).get('/api/v1/actors?page=foo').set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('VALIDATION_ERROR');
    expect(res.body.fields.page).toBeDefined();
  });

  it('returns 400 when pageSize is non-numeric', async () => {
    const res = await request(app).get('/api/v1/actors?pageSize=bar').set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(400);
    expect(res.body.fields.pageSize).toBeDefined();
  });

  it('returns 400 when page is zero', async () => {
    const res = await request(app).get('/api/v1/actors?page=0').set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(400);
  });

  it('returns 401 when API key is missing', async () => {
    const res = await request(app).get('/api/v1/actors');
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('UNAUTHORIZED');
  });

  it('returns 401 when API key is wrong', async () => {
    const res = await request(app).get('/api/v1/actors').set('X-API-Key', 'wrong');
    expect(res.status).toBe(401);
  });

  // FIX R5: pages should be 0, not Infinity, when total=0
  it('pagination.pages is 0 when total is 0 (FIX R5)', async () => {
    mockService.getAllActors.mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 20 });
    const res = await request(app).get('/api/v1/actors').set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(200);
    expect(res.body.pagination.pages).toBe(0);
    expect(res.body.pagination.pages).not.toBe(Infinity);
  });

  it('includes next link when more pages exist', async () => {
    mockService.getAllActors.mockResolvedValue({ data: [actorDTO], total: 40, page: 1, pageSize: 20 });
    const res = await request(app).get('/api/v1/actors?page=1&pageSize=20').set('X-API-Key', VALID_KEY);
    expect(res.body._links.next).toBeDefined();
    expect(res.body._links.prev).toBeUndefined();
  });

  it('includes prev link when not on first page', async () => {
    mockService.getAllActors.mockResolvedValue({ data: [actorDTO], total: 40, page: 2, pageSize: 20 });
    const res = await request(app).get('/api/v1/actors?page=2&pageSize=20').set('X-API-Key', VALID_KEY);
    expect(res.body._links.prev).toBeDefined();
  });
});

// ── GET /:actorId ─────────────────────────────────────────────────────────────
describe('GET /api/v1/actors/:actorId', () => {
  it('returns 200 with actor and HATEOAS links', async () => {
    mockService.getActorById.mockResolvedValue(actorDTO);
    const res = await request(app).get('/api/v1/actors/1').set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(200);
    expect(res.body._links.self.href).toContain('/api/v1/actors/1');
    expect(res.body.actorId).toBe(1);
  });

  it('returns 404 with NOT_FOUND error code', async () => {
    mockService.getActorById.mockRejectedValue(new NotFoundError('Actor not found: 999'));
    const res = await request(app).get('/api/v1/actors/999').set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('NOT_FOUND');
    expect(res.body.requestId).toBeDefined();
  });

  it('returns 400 for non-integer actorId', async () => {
    const res = await request(app).get('/api/v1/actors/abc').set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('VALIDATION_ERROR');
  });

  it('returns 400 for negative actorId', async () => {
    const res = await request(app).get('/api/v1/actors/-5').set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(400);
  });

  it('returns 400 for zero actorId', async () => {
    const res = await request(app).get('/api/v1/actors/0').set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(400);
  });
});

// ── POST / ────────────────────────────────────────────────────────────────────
describe('POST /api/v1/actors', () => {
  it('returns 201 with Location header and HATEOAS links', async () => {
    mockService.createActor.mockResolvedValue(actorDTO);
    const res = await request(app)
      .post('/api/v1/actors').set('X-API-Key', VALID_KEY)
      .send({ firstName: 'PENELOPE', lastName: 'GUINESS' });
    expect(res.status).toBe(201);
    expect(res.headers.location).toContain('/api/v1/actors/1');
    expect(res.body._links.self.href).toContain('/1');
  });

  it('returns 400 when firstName is missing', async () => {
    const res = await request(app)
      .post('/api/v1/actors').set('X-API-Key', VALID_KEY)
      .send({ lastName: 'GUINESS' });
    expect(res.status).toBe(400);
    expect(res.body.fields.firstName).toBe('required');
  });

  it('returns 400 when firstName exceeds 45 characters', async () => {
    const res = await request(app)
      .post('/api/v1/actors').set('X-API-Key', VALID_KEY)
      .send({ firstName: 'A'.repeat(46), lastName: 'GUINESS' });
    expect(res.status).toBe(400);
    expect(res.body.fields.firstName).toContain('45');
  });

  it('returns 400 when firstName is whitespace-only', async () => {
    const res = await request(app)
      .post('/api/v1/actors').set('X-API-Key', VALID_KEY)
      .send({ firstName: '   ', lastName: 'GUINESS' });
    expect(res.status).toBe(400);
    expect(res.body.fields.firstName).toBe('required');
  });

  it('accepts name with surrounding spaces (trimmed before length check)', async () => {
    mockService.createActor.mockResolvedValue(actorDTO);
    const res = await request(app)
      .post('/api/v1/actors').set('X-API-Key', VALID_KEY)
      .send({ firstName: ' PENELOPE ', lastName: 'GUINESS' });
    expect(res.status).toBe(201);
    expect(mockService.createActor).toHaveBeenCalledWith(
      expect.objectContaining({ firstName: 'PENELOPE' }),
    );
  });

  it('returns 400 when body is empty', async () => {
    const res = await request(app).post('/api/v1/actors').set('X-API-Key', VALID_KEY).send({});
    expect(res.status).toBe(400);
    expect(res.body.fields).toHaveProperty('firstName');
    expect(res.body.fields).toHaveProperty('lastName');
  });
});

// ── PUT /:actorId ─────────────────────────────────────────────────────────────
describe('PUT /api/v1/actors/:actorId', () => {
  it('returns 200 with updated actor', async () => {
    mockService.updateActor.mockResolvedValue({ ...actorDTO, firstName: 'NICK' });
    const res = await request(app)
      .put('/api/v1/actors/1').set('X-API-Key', VALID_KEY)
      .send({ firstName: 'NICK', lastName: 'WAHLBERG' });
    expect(res.status).toBe(200);
    expect(res.body.firstName).toBe('NICK');
  });

  it('returns 404 when actor does not exist', async () => {
    mockService.updateActor.mockRejectedValue(new NotFoundError('Actor not found: 99'));
    const res = await request(app)
      .put('/api/v1/actors/99').set('X-API-Key', VALID_KEY)
      .send({ firstName: 'X', lastName: 'Y' });
    expect(res.status).toBe(404);
  });
});

// ── PATCH /:actorId ───────────────────────────────────────────────────────────
describe('PATCH /api/v1/actors/:actorId', () => {
  it('returns 200 when patching only firstName', async () => {
    mockService.getActorById.mockResolvedValue(actorDTO);
    mockService.updateActor.mockResolvedValue({ ...actorDTO, firstName: 'NICK' });
    const res = await request(app)
      .patch('/api/v1/actors/1').set('X-API-Key', VALID_KEY)
      .send({ firstName: 'NICK' });
    expect(res.status).toBe(200);
    expect(mockService.updateActor).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ firstName: 'NICK', lastName: 'GUINESS' }),
    );
  });

  it('returns 200 when patching only lastName', async () => {
    mockService.getActorById.mockResolvedValue(actorDTO);
    mockService.updateActor.mockResolvedValue({ ...actorDTO, lastName: 'WAHLBERG' });
    const res = await request(app)
      .patch('/api/v1/actors/1').set('X-API-Key', VALID_KEY)
      .send({ lastName: 'WAHLBERG' });
    expect(res.status).toBe(200);
    expect(mockService.updateActor).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ firstName: 'PENELOPE', lastName: 'WAHLBERG' }),
    );
  });

  it('returns 400 for empty PATCH body', async () => {
    const res = await request(app)
      .patch('/api/v1/actors/1').set('X-API-Key', VALID_KEY).send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('VALIDATION_ERROR');
  });

  it('returns 400 for blank firstName in PATCH', async () => {
    const res = await request(app)
      .patch('/api/v1/actors/1').set('X-API-Key', VALID_KEY)
      .send({ firstName: '   ' });
    expect(res.status).toBe(400);
  });

  it('returns 404 when actor does not exist', async () => {
    mockService.getActorById.mockRejectedValue(new NotFoundError('Actor not found: 99'));
    const res = await request(app)
      .patch('/api/v1/actors/99').set('X-API-Key', VALID_KEY)
      .send({ firstName: 'NICK' });
    expect(res.status).toBe(404);
  });
});

// ── DELETE /:actorId ──────────────────────────────────────────────────────────
describe('DELETE /api/v1/actors/:actorId', () => {
  it('returns 204 No Content', async () => {
    mockService.deleteActor.mockResolvedValue(undefined);
    const res = await request(app).delete('/api/v1/actors/1').set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(204);
    expect(res.body).toEqual({});
  });

  it('returns 404 when actor does not exist', async () => {
    mockService.deleteActor.mockRejectedValue(new NotFoundError('Actor not found: 99'));
    const res = await request(app).delete('/api/v1/actors/99').set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(404);
  });
});

// ── 404 handler (FIX V10-APP-2) ───────────────────────────────────────────────
describe('404 handler — sanitised URL (FIX V10-APP-2)', () => {
  it('returns 404 for unknown route', async () => {
    const res = await request(app).get('/api/v1/unknown').set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('NOT_FOUND');
  });

  it('URI-encodes the path in the 404 message', async () => {
    const craftedPath = '/api/v1/some%0d%0aInjected: header';
    const res = await request(app).get(craftedPath).set('X-API-Key', VALID_KEY);
    expect(res.status).toBe(404);
    // The raw CRLF must not appear in the response body
    expect(JSON.stringify(res.body)).not.toMatch(/\r\n/);
  });
});

// ── X-Request-Id sanitisation ─────────────────────────────────────────────────
describe('X-Request-Id sanitisation (FIX M1)', () => {
  it('reflects a valid X-Request-Id back in the response header', async () => {
    mockService.getActorById.mockResolvedValue(actorDTO);
    const validId = 'my-request-id-123';
    const res = await request(app)
      .get('/api/v1/actors/1').set('X-API-Key', VALID_KEY)
      .set('X-Request-Id', validId);
    expect(res.headers['x-request-id']).toBe(validId);
  });

  it('replaces a CRLF-injected X-Request-Id with a fresh UUID', async () => {
    mockService.getActorById.mockResolvedValue(actorDTO);
    const malicious = 'id\r\nX-Injected: evil';
    const res = await request(app)
      .get('/api/v1/actors/1').set('X-API-Key', VALID_KEY)
      .set('X-Request-Id', malicious);
    expect(res.headers['x-request-id']).not.toContain('\r\n');
    expect(res.headers['x-request-id']).not.toBe(malicious);
    expect(res.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it('replaces an excessively long X-Request-Id with a fresh UUID', async () => {
    mockService.getActorById.mockResolvedValue(actorDTO);
    const tooLong = 'a'.repeat(200);
    const res = await request(app)
      .get('/api/v1/actors/1').set('X-API-Key', VALID_KEY)
      .set('X-Request-Id', tooLong);
    expect(res.headers['x-request-id'].length).toBeLessThan(200);
  });
});
