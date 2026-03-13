/**
 * @fileoverview Actor Router — LLM-converted from ActorController.java  (v10)
 *
 * Converted from: src/main/java/com/example/sakila/actor/ActorController.java
 * Source pattern: Spring Boot @RestController with HATEOAS EntityModel/CollectionModel
 *
 * Conversion notes:
 *   - @GetMapping("/") → router.get('/')
 *   - Spring HATEOAS EntityModel/CollectionModel → _links objects on response JSON
 *   - @PathVariable → req.params
 *   - @RequestBody   → req.body (validated in router)
 *   - ResponseEntity<> status codes preserved (200, 201, 204)
 *   - NotFoundError imported from errors layer (mirrors Spring 404 behaviour)
 */

'use strict';

const express         = require('express');
const rateLimit       = require('express-rate-limit');
const ValidationError = require('../errors/validation.error');
const NotFoundError   = require('../errors/not-found.error');

/**
 * Build and return the actor router with an injected service.
 *
 * @param {import('../services/actor.service')} actorService
 * @returns {import('express').Router}
 */
function createActorRouter(actorService) {
  const router = express.Router();

  // ── Rate limiters ───────────────────────────────────────────────────────────
  const readLimiter = rateLimit({
    windowMs: 60_000, max: 300,
    standardHeaders: true, legacyHeaders: false,
    message: { error: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests' },
  });
  const writeLimiter = rateLimit({
    windowMs: 60_000, max: 60,
    standardHeaders: true, legacyHeaders: false,
    message: { error: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests' },
  });

  // ── Helpers ─────────────────────────────────────────────────────────────────

  /**
   * Parse a positive-integer path parameter.
   * @param {string} raw
   * @returns {number}
   * @throws {ValidationError}
   */
  function parseActorId(raw) {
    const id = parseInt(raw, 10);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ValidationError('actorId must be a positive integer', { actorId: 'invalid' });
    }
    return id;
  }

  /**
   * Parse a pagination query parameter; reject non-numeric with 400.
   * @param {string|undefined} raw
   * @param {string}           name
   * @param {number}           defaultValue
   * @returns {number}
   */
  function parsePaginationParam(raw, name, defaultValue) {
    if (raw === undefined || raw === '') return defaultValue;
    const n = parseInt(raw, 10);
    if (!Number.isInteger(n) || n < 1) {
      throw new ValidationError(
        `${name} must be a positive integer`,
        { [name]: 'must be a positive integer' },
      );
    }
    return n;
  }

  /**
   * Validate full actor body (PUT — both fields required).
   * @param {unknown} body
   * @returns {{ firstName: string, lastName: string }}
   */
  function validateActorBody(body) {
    const raw       = body ?? {};
    const firstName = typeof raw.firstName === 'string' ? raw.firstName.trim() : '';
    const lastName  = typeof raw.lastName  === 'string' ? raw.lastName.trim()  : '';
    const fields    = {};
    if (!firstName)                fields.firstName = 'required';
    else if (firstName.length > 45) fields.firstName = 'max 45 characters';
    if (!lastName)                 fields.lastName  = 'required';
    else if (lastName.length > 45) fields.lastName  = 'max 45 characters';
    if (Object.keys(fields).length) {
      throw new ValidationError('Request body validation failed', fields);
    }
    return { firstName, lastName };
  }

  /**
   * Validate partial actor body (PATCH — at least one field required).
   * @param {unknown} body
   * @returns {{ firstName?: string, lastName?: string }}
   */
  function validateActorPatch(body) {
    const raw       = body ?? {};
    const firstName = typeof raw.firstName === 'string' ? raw.firstName.trim() : undefined;
    const lastName  = typeof raw.lastName  === 'string' ? raw.lastName.trim()  : undefined;
    const fields    = {};
    if (firstName !== undefined && !firstName) fields.firstName = 'must not be blank';
    if (firstName !== undefined && firstName.length > 45) fields.firstName = 'max 45 characters';
    if (lastName  !== undefined && !lastName)  fields.lastName  = 'must not be blank';
    if (lastName  !== undefined && lastName.length  > 45) fields.lastName  = 'max 45 characters';
    if (firstName === undefined && lastName === undefined) {
      throw new ValidationError(
        'PATCH body must include at least one of firstName or lastName',
        { body: 'at least one field required' },
      );
    }
    if (Object.keys(fields).length) {
      throw new ValidationError('Request body validation failed', fields);
    }
    return { firstName, lastName };
  }

  /**
   * Attach HATEOAS _links to a DTO (mirrors Spring EntityModel).
   * @param {Object} data
   * @param {string} selfHref
   * @param {string} baseHref
   * @returns {Object}
   */
  function withLinks(data, selfHref, baseHref) {
    return Object.assign({}, data, {
      _links: {
        self:   { href: selfHref },
        actors: { href: baseHref },
      },
    });
  }

  // ── GET /api/v1/actors  (mirrors getAllActors()) ────────────────────────────
  router.get('/', readLimiter, async (req, res, next) => {
    try {
      const page     = parsePaginationParam(req.query.page,     'page',     1);
      const pageSize = parsePaginationParam(req.query.pageSize, 'pageSize', 20);
      const result   = await actorService.getAllActors({ page, pageSize });
      const base     = req.baseUrl;
      const total    = result.pageSize > 0 ? Math.ceil(result.total / result.pageSize) : 0;

      return res.status(200).json({
        _embedded: {
          actors: result.data.map(a => withLinks(a, `${base}/${a.actorId}`, base)),
        },
        _links: {
          self: { href: `${base}?page=${page}&pageSize=${pageSize}` },
          ...(page > 1       ? { prev: { href: `${base}?page=${page - 1}&pageSize=${pageSize}` } } : {}),
          ...(page < total   ? { next: { href: `${base}?page=${page + 1}&pageSize=${pageSize}` } } : {}),
        },
        pagination: { total: result.total, page: result.page, pageSize: result.pageSize, pages: total },
      });
    } catch (err) { next(err); }
  });

  // ── GET /api/v1/actors/:actorId  (mirrors getActorById()) ──────────────────
  router.get('/:actorId', readLimiter, async (req, res, next) => {
    try {
      const actorId = parseActorId(req.params.actorId);
      const actor   = await actorService.getActorById(actorId);
      return res.status(200).json(withLinks(actor, `${req.baseUrl}/${actorId}`, req.baseUrl));
    } catch (err) { next(err); }
  });

  // ── POST /api/v1/actors  (mirrors createActor()) ───────────────────────────
  router.post('/', writeLimiter, async (req, res, next) => {
    try {
      const body     = validateActorBody(req.body);
      const actor    = await actorService.createActor(body);
      const selfHref = `${req.baseUrl}/${actor.actorId}`;
      return res.status(201).location(selfHref).json(withLinks(actor, selfHref, req.baseUrl));
    } catch (err) { next(err); }
  });

  // ── PUT /api/v1/actors/:actorId  (mirrors updateActor() — full replace) ────
  router.put('/:actorId', writeLimiter, async (req, res, next) => {
    try {
      const actorId = parseActorId(req.params.actorId);
      const body    = validateActorBody(req.body);
      const actor   = await actorService.updateActor(actorId, body);
      return res.status(200).json(withLinks(actor, `${req.baseUrl}/${actorId}`, req.baseUrl));
    } catch (err) { next(err); }
  });

  // ── PATCH /api/v1/actors/:actorId  (partial update) ───────────────────────
  router.patch('/:actorId', writeLimiter, async (req, res, next) => {
    try {
      const actorId = parseActorId(req.params.actorId);
      const patch   = validateActorPatch(req.body);
      const current = await actorService.getActorById(actorId);
      const merged  = {
        firstName: patch.firstName !== undefined ? patch.firstName : current.firstName,
        lastName:  patch.lastName  !== undefined ? patch.lastName  : current.lastName,
      };
      const actor = await actorService.updateActor(actorId, merged);
      return res.status(200).json(withLinks(actor, `${req.baseUrl}/${actorId}`, req.baseUrl));
    } catch (err) { next(err); }
  });

  // ── DELETE /api/v1/actors/:actorId  (mirrors deleteActor()) ───────────────
  router.delete('/:actorId', writeLimiter, async (req, res, next) => {
    try {
      const actorId = parseActorId(req.params.actorId);
      await actorService.deleteActor(actorId);
      return res.status(204).send();
    } catch (err) { next(err); }
  });

  return router;
}

module.exports = { createActorRouter };
