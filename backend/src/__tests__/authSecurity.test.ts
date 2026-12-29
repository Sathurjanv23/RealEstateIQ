import crypto from 'crypto';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { OAuth2Client } from 'google-auth-library';
import {
  register,
  login,
  googleAuth,
  sendRegistrationOtp,
  verifyOtpAndRegister,
  hashOtp,
} from '../controllers/authController';
import authRoutes from '../routes/authRoutes';
import { User } from '../models/User';
import { Otp } from '../models/Otp';
import { emailService, escapeHtml } from '../services/emailService';
import * as auditLogger from '../utils/auditLogger';
import { logger } from '../utils/logger';

function createMockRes() {
  const res: any = {
    statusCode: 200,
    body: undefined,
    status: jest.fn(function (this: any, code: number) {
      this.statusCode = code;
      return this;
    }),
    json: jest.fn(function (this: any, payload: any) {
      this.body = payload;
      return this;
    }),
  };
  return res;
}

describe('Auth Security Hardening (Offline Unit Tests)', () => {
  const originalEnv = process.env;
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.restoreAllMocks();
    process.env = {
      ...originalEnv,
      JWT_SECRET: 'test-jwt-secret-key-for-unit-tests-only',
      GOOGLE_CLIENT_ID: 'test-google-client-id.apps.googleusercontent.com',
      NODE_ENV: 'test',
    };
    jest.spyOn(auditLogger, 'audit').mockResolvedValue(undefined);
    jest.spyOn(logger, 'info').mockImplementation(() => logger);
    jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    jest.spyOn(logger, 'error').mockImplementation(() => logger);
  });

  afterAll(() => {
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  describe('Otp model schema', () => {
    it('defines attempts with default 0 and min 0', () => {
      const attemptsPath: any = Otp.schema.path('attempts');
      expect(attemptsPath).toBeDefined();
      expect(attemptsPath.options.default).toBe(0);
      expect(attemptsPath.options.min).toBe(0);
    });
  });

  describe('OTP crypto & lockout (SEC-010)', () => {
    it('sendRegistrationOtp uses CSPRNG and stores hashed OTP (not plaintext)', async () => {
      jest.spyOn(User, 'findOne').mockResolvedValue(null as any);
      jest.spyOn(Otp, 'deleteMany').mockResolvedValue({ acknowledged: true, deletedCount: 0 } as any);
      const createOtpSpy = jest.spyOn(Otp, 'create').mockResolvedValue({} as any);
      const randomIntSpy = jest.spyOn(crypto, 'randomInt').mockImplementation(() => 654321 as any);
      const sendOtpSpy = jest.spyOn(emailService, 'sendOtpEmail').mockResolvedValue(true);

      const req: any = {
        body: { email: '  NewUser@Example.COM  ', name: 'New User' },
        ip: '127.0.0.1',
      };
      const res = createMockRes();
      const next = jest.fn();

      await sendRegistrationOtp(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(randomIntSpy).toHaveBeenCalledWith(100000, 1000000);
      expect(createOtpSpy).toHaveBeenCalledTimes(1);

      const createdRecord = createOtpSpy.mock.calls[0][0] as any;
      expect(createdRecord.email).toBe('newuser@example.com');
      expect(createdRecord.otp).not.toBe('654321');
      expect(createdRecord.otp).toMatch(/^[a-f0-9]{64}$/);
      expect(createdRecord.otp).toBe(hashOtp('newuser@example.com', '654321'));
      expect(createdRecord.attempts).toBe(0);

      expect(sendOtpSpy).toHaveBeenCalledWith('newuser@example.com', '654321', 'New User');
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: expect.objectContaining({ expiresInSeconds: 600 }),
        })
      );
    });

    it('verifyOtpAndRegister accepts matching OTP, deletes atomically, and issues HS256 JWT', async () => {
      const email = 'verify@example.com';
      const plainOtp = '246810';
      const storedRecord = {
        _id: 'otp-id-1',
        email,
        otp: hashOtp(email, plainOtp),
        attempts: 0,
        expiresAt: new Date(Date.now() + 60_000),
      };

      jest.spyOn(User, 'findOne').mockResolvedValue(null as any);
      jest.spyOn(Otp, 'findOne').mockResolvedValue(storedRecord as any);
      jest.spyOn(Otp, 'findOneAndUpdate').mockResolvedValue({ ...storedRecord, attempts: 1 } as any);
      const findOneAndDeleteSpy = jest
        .spyOn(Otp, 'findOneAndDelete')
        .mockResolvedValue(storedRecord as any);
      jest.spyOn(bcrypt, 'hash').mockResolvedValue('hashed-pw' as never);
      jest.spyOn(User, 'create').mockResolvedValue({
        _id: { toString: () => 'user-id-1' },
        name: 'Verify User',
        email,
        role: 'USER',
      } as any);

      const req: any = {
        body: {
          name: ' Verify User ',
          email: ' VERIFY@EXAMPLE.COM ',
          password: 'Password@123',
          otp: plainOtp,
        },
        ip: '127.0.0.1',
      };
      const res = createMockRes();
      const next = jest.fn();

      await verifyOtpAndRegister(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(findOneAndDeleteSpy).toHaveBeenCalledWith({ _id: 'otp-id-1' });
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.body.success).toBe(true);

      const decodedHeader = jwt.decode(res.body.data.token, { complete: true })?.header;
      expect(decodedHeader?.alg).toBe('HS256');
    });

    it('verifyOtpAndRegister rejects concurrent double-registration if atomic delete returns null', async () => {
      const email = 'race@example.com';
      const plainOtp = '112233';
      const storedRecord = {
        _id: 'otp-race-1',
        email,
        otp: hashOtp(email, plainOtp),
        attempts: 0,
        expiresAt: new Date(Date.now() + 60_000),
      };

      jest.spyOn(User, 'findOne').mockResolvedValue(null as any);
      jest.spyOn(Otp, 'findOne').mockResolvedValue(storedRecord as any);
      jest.spyOn(Otp, 'findOneAndUpdate').mockResolvedValue({ ...storedRecord, attempts: 1 } as any);
      jest.spyOn(Otp, 'findOneAndDelete').mockResolvedValue(null as any);
      const userCreateSpy = jest.spyOn(User, 'create');

      const req: any = {
        body: { name: 'Race User', email, password: 'Password@123', otp: plainOtp },
        ip: '127.0.0.1',
      };
      const res = createMockRes();
      const next = jest.fn();

      await verifyOtpAndRegister(req, res, next);

      expect(userCreateSpy).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledTimes(1);
      const err = next.mock.calls[0][0];
      expect(err.statusCode).toBe(400);
      expect(err.code).toBe('OTP_EXPIRED');
    });

    it('verifyOtpAndRegister atomically increments attempts on wrong OTP and locks out at 5 attempts (429)', async () => {
      const email = 'bruteforce@example.com';
      let currentAttempts = 0;

      jest.spyOn(User, 'findOne').mockResolvedValue(null as any);
      jest.spyOn(Otp, 'findOne').mockImplementation(
        (() =>
          Promise.resolve({
            _id: 'otp-bf-1',
            email,
            otp: hashOtp(email, '999999'),
            attempts: currentAttempts,
            expiresAt: new Date(Date.now() + 60_000),
          })) as any
      );
      const findOneAndUpdateSpy = jest.spyOn(Otp, 'findOneAndUpdate').mockImplementation(
        (() => {
          if (currentAttempts >= 5) {
            return Promise.resolve(null);
          }
          currentAttempts += 1;
          return Promise.resolve({
            _id: 'otp-bf-1',
            email,
            otp: hashOtp(email, '999999'),
            attempts: currentAttempts,
            expiresAt: new Date(Date.now() + 60_000),
          });
        }) as any
      );
      const deleteOneSpy = jest
        .spyOn(Otp, 'deleteOne')
        .mockResolvedValue({ acknowledged: true, deletedCount: 1 } as any);

      for (let i = 0; i < 5; i++) {
        const req: any = {
          body: { name: 'BF User', email, password: 'Password@123', otp: '000000' },
          ip: '127.0.0.1',
        };
        const res = createMockRes();
        const next = jest.fn();

        await verifyOtpAndRegister(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);
        const err = next.mock.calls[0][0];
        expect(err.statusCode).toBe(400);
        expect(err.code).toBe('INVALID_OTP');
      }

      expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(5);
      expect(findOneAndUpdateSpy).toHaveBeenLastCalledWith(
        { _id: 'otp-bf-1', attempts: { $lt: 5 } },
        { $inc: { attempts: 1 } },
        { new: true }
      );
      expect(currentAttempts).toBe(5);

      // 6th attempt must lock out atomically even with the correct OTP
      const lockoutReq: any = {
        body: { name: 'BF User', email, password: 'Password@123', otp: '999999' },
        ip: '127.0.0.1',
      };
      const lockoutRes = createMockRes();
      const lockoutNext = jest.fn();

      await verifyOtpAndRegister(lockoutReq, lockoutRes, lockoutNext);

      expect(deleteOneSpy).toHaveBeenCalledWith({ _id: 'otp-bf-1' });
      expect(lockoutNext).toHaveBeenCalledTimes(1);
      const lockoutErr = lockoutNext.mock.calls[0][0];
      expect(lockoutErr.statusCode).toBe(429);
      expect(lockoutErr.code).toBe('OTP_MAX_ATTEMPTS');
    });

    it('verifyOtpAndRegister handles non-matching hash length without throwing', async () => {
      const email = 'legacy@example.com';
      const legacyRecord = {
        _id: 'otp-legacy-1',
        email,
        otp: '123456', // legacy plaintext shorter than 64-byte SHA-256 hex
        attempts: 0,
        expiresAt: new Date(Date.now() + 60_000),
      };
      jest.spyOn(User, 'findOne').mockResolvedValue(null as any);
      jest.spyOn(Otp, 'findOne').mockResolvedValue(legacyRecord as any);
      const findOneAndUpdateSpy = jest
        .spyOn(Otp, 'findOneAndUpdate')
        .mockResolvedValue({ ...legacyRecord, attempts: 1 } as any);

      const req: any = {
        body: { name: 'Legacy User', email, password: 'Password@123', otp: '123456' },
        ip: '127.0.0.1',
      };
      const res = createMockRes();
      const next = jest.fn();

      await verifyOtpAndRegister(req, res, next);

      expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].statusCode).toBe(400);
      expect(next.mock.calls[0][0].code).toBe('INVALID_OTP');
    });
  });

  describe('Google OAuth hardening (SEC-011)', () => {
    it('POST /api/auth/google route rejects missing, empty, object, and array tokens with 400', async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/auth', authRoutes);

      const payloads = [
        {},
        { credential: '' },
        { accessToken: '   ' },
        { credential: { $gt: '' } },
        { credential: ['abc'] },
        { accessToken: { token: 'x' } },
        { accessToken: ['abc'] },
      ];

      for (const payload of payloads) {
        const res = await request(app).post('/api/auth/google').send(payload);
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(res.body.code).toBe('VALIDATION_ERROR');
      }
    });

    it('googleAuth rejects missing credential/accessToken with 400', async () => {
      const req: any = { body: {} };
      const res = createMockRes();
      const next = jest.fn();

      await googleAuth(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].statusCode).toBe(400);
      expect(next.mock.calls[0][0].code).toBe('MISSING_CREDENTIAL');
    });

    it('googleAuth rejects unconfigured GOOGLE_CLIENT_ID for accessToken flow', async () => {
      delete process.env.GOOGLE_CLIENT_ID;
      const req: any = { body: { accessToken: 'ya29.fake-token' } };
      const res = createMockRes();
      const next = jest.fn();

      await googleAuth(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].statusCode).toBe(500);
      expect(next.mock.calls[0][0].code).toBe('GOOGLE_NOT_CONFIGURED');
    });

    it('googleAuth rejects accessToken with wrong audience before calling userinfo', async () => {
      const fetchMock = jest.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({ aud: 'other-app.apps.googleusercontent.com', azp: 'other-app' }),
      });
      global.fetch = fetchMock as any;

      const req: any = { body: { accessToken: 'ya29.wrong-aud' } };
      const res = createMockRes();
      const next = jest.fn();

      await googleAuth(req, res, next);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toContain('https://oauth2.googleapis.com/tokeninfo?access_token=');
      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].statusCode).toBe(401);
      expect(next.mock.calls[0][0].code).toBe('INVALID_GOOGLE_TOKEN');
    });

    it('googleAuth rejects accessToken when email_verified is false', async () => {
      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ aud: process.env.GOOGLE_CLIENT_ID }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            sub: 'g-123',
            email: 'unverified@example.com',
            email_verified: false,
            name: 'Unverified',
          }),
        });
      global.fetch = fetchMock as any;

      const req: any = { body: { accessToken: 'ya29.unverified' } };
      const res = createMockRes();
      const next = jest.fn();

      await googleAuth(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].statusCode).toBe(401);
      expect(next.mock.calls[0][0].code).toBe('UNVERIFIED_GOOGLE_EMAIL');
    });

    it('googleAuth rejects credential when email_verified is false', async () => {
      jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockImplementation(
        (() =>
          Promise.resolve({
            getPayload: () => ({
              sub: 'g-456',
              email: 'unverified@example.com',
              email_verified: false,
            }),
          })) as any
      );

      const req: any = { body: { credential: 'fake.id.token' } };
      const res = createMockRes();
      const next = jest.fn();

      await googleAuth(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].statusCode).toBe(401);
      expect(next.mock.calls[0][0].code).toBe('UNVERIFIED_GOOGLE_EMAIL');
    });

    it('googleAuth blocks silent linking to an unverified local password account (409)', async () => {
      jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockImplementation(
        (() =>
          Promise.resolve({
            getPayload: () => ({
              sub: 'g-victim',
              email: 'victim@example.com',
              email_verified: true,
              name: 'Victim',
            }),
          })) as any
      );
      const saveSpy = jest.fn();
      jest.spyOn(User, 'findOne').mockResolvedValue({
        _id: 'u-victim',
        email: 'victim@example.com',
        role: 'USER',
        emailVerified: false,
        save: saveSpy,
      } as any);

      const req: any = { body: { credential: 'valid.id.token' }, ip: '127.0.0.1' };
      const res = createMockRes();
      const next = jest.fn();

      await googleAuth(req, res, next);

      expect(saveSpy).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].statusCode).toBe(409);
      expect(next.mock.calls[0][0].code).toBe('UNVERIFIED_EMAIL_ACCOUNT_EXISTS');
    });

    it('register rejects unverified signup in production (403 EMAIL_OTP_REQUIRED)', async () => {
      process.env.NODE_ENV = 'production';
      const createSpy = jest.spyOn(User, 'create');
      const req: any = {
        body: { name: 'Prod User', email: 'prod@example.com', password: 'Password@123' },
        ip: '127.0.0.1',
      };
      const res = createMockRes();
      const next = jest.fn();

      await register(req, res, next);

      expect(createSpy).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].statusCode).toBe(403);
      expect(next.mock.calls[0][0].code).toBe('EMAIL_OTP_REQUIRED');
    });

    it('googleAuth does not leak internal error details on verifyIdToken or fetch failure', async () => {
      const secretErrMsg = 'INTERNAL_SECRET_DIAGNOSTIC_12345';
      jest
        .spyOn(OAuth2Client.prototype, 'verifyIdToken')
        .mockImplementation((() => Promise.reject(new Error(secretErrMsg))) as any);

      const credReq: any = { body: { credential: 'bad.id.token' } };
      const credNext = jest.fn();
      await googleAuth(credReq, createMockRes(), credNext);

      expect(credNext.mock.calls[0][0].statusCode).toBe(401);
      expect(credNext.mock.calls[0][0].message).not.toContain(secretErrMsg);

      global.fetch = jest.fn().mockRejectedValue(new Error(secretErrMsg)) as any;
      const tokenReq: any = { body: { accessToken: 'bad.access.token' } };
      const tokenNext = jest.fn();
      await googleAuth(tokenReq, createMockRes(), tokenNext);

      expect(tokenNext.mock.calls[0][0].statusCode).toBe(401);
      expect(tokenNext.mock.calls[0][0].message).not.toContain(secretErrMsg);
    });
  });

  describe('Email normalization & JWT secret enforcement', () => {
    it('register normalizes email to lowercase and trimmed', async () => {
      const findOneSpy = jest.spyOn(User, 'findOne').mockResolvedValue(null as any);
      jest.spyOn(bcrypt, 'hash').mockResolvedValue('hashed-pw' as never);
      const createSpy = jest.spyOn(User, 'create').mockResolvedValue({
        _id: { toString: () => 'u-1' },
        name: 'Case User',
        email: 'caseuser@example.com',
        role: 'USER',
      } as any);

      const req: any = {
        body: { name: 'Case User', email: '  CaseUser@EXAMPLE.com ', password: 'Password@123' },
        ip: '127.0.0.1',
      };
      const res = createMockRes();
      const next = jest.fn();

      await register(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(findOneSpy).toHaveBeenCalledWith({ email: 'caseuser@example.com' });
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'caseuser@example.com' })
      );
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('login normalizes email to lowercase and trimmed', async () => {
      const selectMock = jest.fn().mockResolvedValue({
        _id: { toString: () => 'u-2' },
        name: 'Login User',
        email: 'loginuser@example.com',
        role: 'USER',
        comparePassword: jest.fn().mockResolvedValue(true),
      });
      const findOneSpy = jest.spyOn(User, 'findOne').mockReturnValue({ select: selectMock } as any);

      const req: any = {
        body: { email: '  LoginUser@EXAMPLE.com  ', password: 'Password@123' },
        ip: '127.0.0.1',
      };
      const res = createMockRes();
      const next = jest.fn();

      await login(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(findOneSpy).toHaveBeenCalledWith({ email: 'loginuser@example.com' });
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    });

    it('register fails cleanly when JWT_SECRET is missing', async () => {
      delete process.env.JWT_SECRET;
      jest.spyOn(User, 'findOne').mockResolvedValue(null as any);
      jest.spyOn(bcrypt, 'hash').mockResolvedValue('hashed-pw' as never);
      jest.spyOn(User, 'create').mockResolvedValue({
        _id: { toString: () => 'u-3' },
        name: 'No Secret User',
        email: 'nosecret@example.com',
        role: 'USER',
      } as any);

      const req: any = {
        body: { name: 'No Secret User', email: 'nosecret@example.com', password: 'Password@123' },
        ip: '127.0.0.1',
      };
      const res = createMockRes();
      const next = jest.fn();

      await register(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].message).toContain('JWT_SECRET');
    });
  });

  describe('EmailService security (SEC-012)', () => {
    it('escapeHtml escapes &, <, >, ", and single quotes', () => {
      expect(escapeHtml(`<script>alert("xss" & '1')</script>`)).toBe(
        '&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;1&#39;)&lt;/script&gt;'
      );
    });

    it('sendInquiryNotification escapes HTML injection payloads and strips CRLF in subjects', async () => {
      const sendMailMock = jest.fn().mockResolvedValue({});
      const originalTransporter = (emailService as any).transporter;
      (emailService as any).transporter = { sendMail: sendMailMock };

      try {
        const result = await emailService.sendInquiryNotification({
          propertyName: 'Villa <script>alert(1)</script>\r\nBcc: evil@attacker.com',
          propertyLocation: '<b>Colombo</b>',
          inquirerName: 'Alice"><img src=x onerror=alert(1)>\nInjected: yes',
          inquirerPhone: '+94 77 123 4567',
          inquirerEmail: 'alice@example.com',
          preferredDate: '<svg onload=alert(1)>',
          message: 'Hello <script>alert(1)</script>',
        });

        expect(result).toBe(true);
        expect(sendMailMock).toHaveBeenCalledTimes(2);

        const adminMail = sendMailMock.mock.calls[0][0];
        expect(adminMail.html).not.toContain('<script>alert(1)</script>');
        expect(adminMail.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(adminMail.html).toContain('&lt;b&gt;Colombo&lt;/b&gt;');
        expect(adminMail.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(adminMail.html).toContain('&lt;svg onload=alert(1)&gt;');
        expect(adminMail.subject).not.toMatch(/[\r\n]/);

        const userMail = sendMailMock.mock.calls[1][0];
        expect(userMail.html).not.toContain('<script>alert(1)</script>');
        expect(userMail.subject).not.toMatch(/[\r\n]/);
      } finally {
        (emailService as any).transporter = originalTransporter;
      }
    });

    it('sendOtpEmail escapes userName and strips CRLF from subject', async () => {
      const sendMailMock = jest.fn().mockResolvedValue({});
      const originalTransporter = (emailService as any).transporter;
      (emailService as any).transporter = { sendMail: sendMailMock };

      try {
        const result = await emailService.sendOtpEmail(
          'user@example.com',
          '123456\r\nSubject: Hijacked',
          '<script>alert(1)</script>'
        );

        expect(result).toBe(true);
        expect(sendMailMock).toHaveBeenCalledTimes(1);
        const mail = sendMailMock.mock.calls[0][0];
        expect(mail.html).not.toContain('<script>alert(1)</script>');
        expect(mail.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(mail.subject).not.toMatch(/[\r\n]/);
      } finally {
        (emailService as any).transporter = originalTransporter;
      }
    });

    it('sendOtpEmail does not log plaintext OTP in production mode fallback', async () => {
      process.env.NODE_ENV = 'production';
      const originalTransporter = (emailService as any).transporter;
      (emailService as any).transporter = null;

      const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
      const infoSpy = jest.spyOn(logger, 'info').mockImplementation(() => logger);

      try {
        const result = await emailService.sendOtpEmail('prod@example.com', '847291', 'Prod User');
        expect(result).toBe(true);

        const loggedMessages = [
          ...warnSpy.mock.calls.map((c) => String(c[0])),
          ...infoSpy.mock.calls.map((c) => String(c[0])),
        ];
        expect(loggedMessages.some((m) => m.includes('[REDACTED]'))).toBe(true);
        expect(loggedMessages.some((m) => m.includes('847291'))).toBe(false);
      } finally {
        (emailService as any).transporter = originalTransporter;
      }
    });

    it('configures TLS rejectUnauthorized=true by default when creating SMTP transporter', () => {
      process.env.SMTP_HOST = 'smtp.example.com';
      process.env.SMTP_PORT = '587';
      process.env.SMTP_USER = 'sender@example.com';
      process.env.SMTP_PASS = 'secret';
      delete process.env.SMTP_ALLOW_INSECURE_TLS;

      let capturedConfig: unknown;
      jest.isolateModules(() => {
        const mockCreateTransport = jest.fn((cfg: unknown) => {
          capturedConfig = cfg;
          return { sendMail: jest.fn() };
        });
        jest.doMock('nodemailer', () => ({
          __esModule: true,
          default: { createTransport: mockCreateTransport },
          createTransport: mockCreateTransport,
        }));
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require('../services/emailService');
      });
      jest.dontMock('nodemailer');

      expect(capturedConfig).toEqual(
        expect.objectContaining({
          tls: { rejectUnauthorized: true },
        })
      );
    });
  });
});
