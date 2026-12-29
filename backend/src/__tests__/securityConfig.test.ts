import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { Response, NextFunction } from 'express';
import {
  validateJwtSecret,
  assertProductionConfig,
  parseAllowedOrigins,
  isOriginAllowed,
  validateSeedEnvironment,
} from '../config/env';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { User } from '../models/User';

const STRONG_PROD_SECRET = 'a9K!mP2$xQ7#vL4@nR8&zW1^tY6*cF3+';

function createMockResponse() {
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
  return res as unknown as Response & { status: jest.Mock; json: jest.Mock };
}

describe('security config helpers', () => {
  describe('validateJwtSecret', () => {
    it('rejects missing or empty secrets', () => {
      expect(validateJwtSecret(undefined, 'production').valid).toBe(false);
      expect(validateJwtSecret('', 'production').valid).toBe(false);
      expect(validateJwtSecret('   ', 'test').valid).toBe(false);
    });

    it('rejects short secrets in production (case-insensitive NODE_ENV)', () => {
      const result = validateJwtSecret('x9K!mP2$vL4@nR8&zW1^tY', 'production');
      expect(result.valid).toBe(false);
      expect(result.reason).toMatch(/32/);
      expect(validateJwtSecret('x9K!mP2$vL4@nR8&zW1^tY', 'PRODUCTION').valid).toBe(false);
      expect(validateJwtSecret('x9K!mP2$vL4@nR8&zW1^tY', ' Production ').valid).toBe(false);
    });

    it.each([
      'change-this-to-a-very-long-random-value-9999',
      'my-super-long-production-secret-key-9999999',
      'your-secret-key-with-plenty-of-length-here',
      'dev-secret-value-with-more-than-32-chars-x',
      'ci-test-value-with-more-than-32-characters',
      'default-value-with-more-than-32-characters',
      'placeholder-value-with-more-than-32-chars',
      'abcdef123456abcdef123456abcdef123456abcdef',
    ])('rejects weak placeholder secret in production: %s', (weakSecret) => {
      expect(validateJwtSecret(weakSecret, 'production').valid).toBe(false);
    });

    it('accepts strong 32+ character secret in production', () => {
      expect(validateJwtSecret(STRONG_PROD_SECRET, 'production')).toEqual({ valid: true });
    });

    it('accepts CI test secret in test environment', () => {
      expect(validateJwtSecret('ci-test-secret-123456789', 'test')).toEqual({ valid: true });
    });

    it('rejects short secret (< 16 chars) in non-production', () => {
      expect(validateJwtSecret('short-key', 'test').valid).toBe(false);
    });
  });

  describe('parseAllowedOrigins', () => {
    it('trims, normalizes trailing slashes, and drops invalid entries', () => {
      const origins = parseAllowedOrigins(
        ' https://app.example.com/ , http://localhost:3000///, ftp://bad.example.com, not-a-url, https://path.example.com/sub ',
        'production'
      );
      expect(origins).toEqual(['https://app.example.com', 'http://localhost:3000']);
    });

    it('drops wildcard * in production', () => {
      const origins = parseAllowedOrigins('*, https://app.example.com', 'production');
      expect(origins).toEqual(['https://app.example.com']);
    });
  });

  describe('isOriginAllowed', () => {
    const prodOrigins = 'https://realestateiq.example.com,https://admin.example.com/';

    it('allows requests with no Origin header', () => {
      expect(isOriginAllowed(undefined, prodOrigins, 'production')).toBe(true);
    });

    it('allows exact configured origins', () => {
      expect(isOriginAllowed('https://realestateiq.example.com', prodOrigins, 'production')).toBe(true);
      expect(isOriginAllowed('https://admin.example.com', prodOrigins, 'production')).toBe(true);
    });

    it('rejects substring and subdomain spoofing bypasses', () => {
      expect(isOriginAllowed('https://evil-localhost.com', prodOrigins, 'production')).toBe(false);
      expect(isOriginAllowed('https://evil-localhost.com', prodOrigins, 'development')).toBe(false);
      expect(isOriginAllowed('https://127.0.0.1.attacker.com', prodOrigins, 'production')).toBe(false);
      expect(isOriginAllowed('https://127.0.0.1.attacker.com', prodOrigins, 'test')).toBe(false);
      expect(isOriginAllowed('https://evil.vercel.app', prodOrigins, 'production')).toBe(false);
      expect(isOriginAllowed('https://evil.vercel.app', prodOrigins, 'development')).toBe(false);
    });

    it('rejects wildcard * in production', () => {
      expect(isOriginAllowed('https://evil.example.com', '*', 'production')).toBe(false);
      expect(isOriginAllowed('https://evil.example.com', '*', 'development')).toBe(false);
    });

    it('allows http://localhost:<port> and http://127.0.0.1:<port> in dev/test only', () => {
      expect(isOriginAllowed('http://localhost:3000', '', 'development')).toBe(true);
      expect(isOriginAllowed('http://127.0.0.1:5173', '', 'test')).toBe(true);
      expect(isOriginAllowed('http://localhost:3000', '', 'production')).toBe(false);
      expect(isOriginAllowed('http://127.0.0.1:3000', '', 'production')).toBe(false);
    });
  });

  describe('assertProductionConfig', () => {
    it('throws in production with weak JWT_SECRET', () => {
      expect(() =>
        assertProductionConfig({
          NODE_ENV: 'production',
          JWT_SECRET: 'weak-secret-placeholder-1234567890',
          CORS_ORIGIN: 'https://app.example.com',
        })
      ).toThrow(/JWT/);
    });

    it('throws in production with wildcard or empty CORS_ORIGIN', () => {
      expect(() =>
        assertProductionConfig({
          NODE_ENV: 'production',
          JWT_SECRET: STRONG_PROD_SECRET,
          CORS_ORIGIN: '*',
        })
      ).toThrow(/CORS_ORIGIN/);

      expect(() =>
        assertProductionConfig({
          NODE_ENV: 'production',
          JWT_SECRET: STRONG_PROD_SECRET,
          CORS_ORIGIN: 'https://app.example.com, *',
        })
      ).toThrow(/CORS_ORIGIN/);

      expect(() =>
        assertProductionConfig({
          NODE_ENV: 'production',
          JWT_SECRET: STRONG_PROD_SECRET,
          CORS_ORIGIN: '',
        })
      ).toThrow(/CORS_ORIGIN/);
    });

    it('passes in production with strong secret and explicit CORS_ORIGIN', () => {
      expect(() =>
        assertProductionConfig({
          NODE_ENV: 'production',
          JWT_SECRET: STRONG_PROD_SECRET,
          CORS_ORIGIN: 'https://app.example.com',
        })
      ).not.toThrow();
    });
  });

  describe('validateSeedEnvironment', () => {
    it('rejects seeding in production even when ALLOW_SEED=true', () => {
      expect(
        validateSeedEnvironment({
          NODE_ENV: 'production',
          ALLOW_SEED: 'true',
          MONGODB_URI: 'mongodb://127.0.0.1:27017/realestate_iq',
        }).allowed
      ).toBe(false);
    });

    it('rejects remote or SRV MongoDB URIs without ALLOW_SEED=true', () => {
      expect(
        validateSeedEnvironment({
          NODE_ENV: 'development',
          MONGODB_URI: 'mongodb+srv://cluster0.abc.mongodb.net/realestate_iq',
        }).allowed
      ).toBe(false);

      expect(
        validateSeedEnvironment({
          NODE_ENV: 'test',
          MONGO_URI: 'mongodb://remote-host.example.com:27017/realestate_iq',
        }).allowed
      ).toBe(false);

      expect(
        validateSeedEnvironment({
          NODE_ENV: 'development',
          MONGODB_URI: 'mongodb://127.0.0.1:27017,remote.example.com:27017/realestate_iq',
        }).allowed
      ).toBe(false);
    });

    it('allows remote URI in non-production only when ALLOW_SEED=true', () => {
      expect(
        validateSeedEnvironment({
          NODE_ENV: 'development',
          ALLOW_SEED: 'true',
          MONGODB_URI: 'mongodb+srv://cluster0.abc.mongodb.net/realestate_iq',
        })
      ).toEqual({ allowed: true });
    });

    it('allows 127.0.0.1 and localhost in non-production without ALLOW_SEED', () => {
      expect(
        validateSeedEnvironment({
          MONGODB_URI: 'mongodb://127.0.0.1:27017/realestate_iq',
        })
      ).toEqual({ allowed: true });

      expect(
        validateSeedEnvironment({
          NODE_ENV: 'test',
          MONGO_URI: 'mongodb://localhost:27017/realestate_iq',
        })
      ).toEqual({ allowed: true });
    });
  });
});

describe('requireAuth middleware hardening', () => {
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    if (originalJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = originalJwtSecret;
    }
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
    jest.restoreAllMocks();
  });

  it('rejects malformed Bearer authorization headers with extra tokens', async () => {
    const req = {
      headers: { authorization: 'Bearer tok1 extra' },
    } as AuthRequest;
    const res = createMockResponse();
    const next = jest.fn() as NextFunction;

    await requireAuth(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, code: 'AUTH_REQUIRED' })
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 500 when JWT_SECRET is missing', async () => {
    delete process.env.JWT_SECRET;
    const req = {
      headers: { authorization: 'Bearer some.jwt.token' },
    } as AuthRequest;
    const res = createMockResponse();
    const next = jest.fn() as NextFunction;

    await requireAuth(req, res, next);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, code: 'SERVER_ERROR' })
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects non-HS256 signed JWT tokens', async () => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'ci-test-secret-123456789';

    const hs512Token = jwt.sign({ userId: '507f1f77bcf86cd799439011' }, process.env.JWT_SECRET, {
      algorithm: 'HS512',
    });

    const req = {
      headers: { authorization: `Bearer ${hs512Token}` },
    } as AuthRequest;
    const res = createMockResponse();
    const next = jest.fn() as NextFunction;

    await requireAuth(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, code: 'INVALID_TOKEN' })
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects HS256 JWT with invalid userId payload', async () => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'ci-test-secret-123456789';

    const badPayloadToken = jwt.sign({ userId: 12345 }, process.env.JWT_SECRET, {
      algorithm: 'HS256',
    });

    const req = {
      headers: { authorization: `Bearer ${badPayloadToken}` },
    } as AuthRequest;
    const res = createMockResponse();
    const next = jest.fn() as NextFunction;

    await requireAuth(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, code: 'INVALID_TOKEN' })
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects HS256 JWT with non-ObjectId string userId without querying DB', async () => {
    process.env.NODE_ENV = 'test';
    const testSecret = crypto.randomBytes(16).toString('hex');
    process.env.JWT_SECRET = testSecret;
    const findByIdSpy = jest.spyOn(User, 'findById');

    const badIdToken = jwt.sign({ userId: 'not-a-valid-object-id' }, testSecret, {
      algorithm: 'HS256',
    });

    const req = {
      headers: { authorization: `Bearer ${badIdToken}` },
    } as AuthRequest;
    const res = createMockResponse();
    const next = jest.fn() as NextFunction;

    await requireAuth(req, res, next);

    expect(findByIdSpy).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, code: 'INVALID_TOKEN' })
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('accepts valid HS256 token and attaches user', async () => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'ci-test-secret-123456789';
    const userId = '507f1f77bcf86cd799439011';
    const fakeUser = { _id: userId, email: 'user@example.com', role: 'USER' };

    jest.spyOn(User, 'findById').mockReturnValue({
      select: jest.fn().mockResolvedValue(fakeUser),
    } as never);

    const token = jwt.sign({ userId }, process.env.JWT_SECRET, { algorithm: 'HS256' });
    const req = {
      headers: { authorization: `Bearer ${token}` },
    } as AuthRequest;
    const res = createMockResponse();
    const next = jest.fn() as NextFunction;

    await requireAuth(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.user).toEqual(fakeUser);
  });
});
