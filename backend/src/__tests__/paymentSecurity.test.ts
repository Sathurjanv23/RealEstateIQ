import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../app';
import { Payment } from '../models/Payment';
import { Property } from '../models/Property';
import { User } from '../models/User';
import { logger } from '../utils/logger';

const TEST_JWT_SECRET = 'test-jwt-secret-for-payment-security-suite';
const TEST_MERCHANT_ID = '9990001';
const TEST_MERCHANT_SECRET = 'unit-test-payhere-secret-value-xyz';

interface MockPaymentDoc {
  _id: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  propertyId?: mongoose.Types.ObjectId;
  orderId: string;
  amount: number;
  currency: 'LKR' | 'USD';
  packageType: string;
  status: 'pending' | 'completed' | 'failed' | 'cancelled';
  paymentMethod: string;
  payherePaymentId?: string;
  paidAt?: Date;
  lastWebhookStatusCode?: string;
  webhookProcessedAt?: Date;
  entitlementStatus?: 'pending' | 'processing' | 'granted' | 'failed';
  entitlementGrantedAt?: Date;
  sandbox?: boolean;
  customerDetails: { name: string; email: string; phone?: string };
  metadata?: Record<string, unknown>;
}

interface MockPropertyDoc {
  _id: mongoose.Types.ObjectId;
  title: string;
  createdBy: mongoose.Types.ObjectId;
  featured: boolean;
  featuredExpiresAt?: Date | null;
}

interface MockUserDoc {
  _id: mongoose.Types.ObjectId;
  name: string;
  email: string;
  role: 'USER' | 'ADMIN';
  isVerifiedAgent?: boolean;
  subscriptionTier?: 'free' | 'pro';
  subscriptionExpiresAt?: Date | null;
}

function makePayHereMd5Sig(params: {
  merchant_id: string;
  order_id: string;
  payhere_amount: string;
  payhere_currency: string;
  status_code: string;
  secret?: string;
}): string {
  const secretHash = crypto
    .createHash('md5')
    .update(params.secret ?? TEST_MERCHANT_SECRET)
    .digest('hex')
    .toUpperCase();
  return crypto
    .createHash('md5')
    .update(
      `${params.merchant_id}${params.order_id}${params.payhere_amount}${params.payhere_currency}${params.status_code}${secretHash}`
    )
    .digest('hex')
    .toUpperCase();
}

function makeToken(userId: mongoose.Types.ObjectId): string {
  return jwt.sign({ userId: userId.toString() }, TEST_JWT_SECRET, { expiresIn: '1h' });
}

function makeQueryResult<T>(value: T): Promise<T> & { select: jest.Mock } {
  const promise = Promise.resolve(value) as Promise<T> & { select: jest.Mock };
  promise.select = jest.fn().mockResolvedValue(value);
  return promise;
}

describe('Payment security hardening (REIQ-026 / REIQ-027 / REIQ-020 / SEC-002..SEC-006)', () => {
  const originalEnv = process.env;

  const ownerId = new mongoose.Types.ObjectId();
  const otherUserId = new mongoose.Types.ObjectId();
  const adminId = new mongoose.Types.ObjectId();
  const propertyId = new mongoose.Types.ObjectId();

  let users: Map<string, MockUserDoc>;
  let properties: Map<string, MockPropertyDoc>;
  let payments: Map<string, MockPaymentDoc>;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      JWT_SECRET: TEST_JWT_SECRET,
      PAYHERE_MERCHANT_ID: TEST_MERCHANT_ID,
      PAYHERE_MERCHANT_SECRET: TEST_MERCHANT_SECRET,
      PAYHERE_SANDBOX: 'true',
      FRONTEND_URL: 'https://frontend.example.com',
      BACKEND_URL: 'https://backend.example.com',
    };

    users = new Map<string, MockUserDoc>([
      [
        ownerId.toString(),
        {
          _id: ownerId,
          name: 'Alice Owner',
          email: 'owner@example.com',
          role: 'USER',
          isVerifiedAgent: false,
          subscriptionTier: 'free',
          subscriptionExpiresAt: null,
        },
      ],
      [
        otherUserId.toString(),
        {
          _id: otherUserId,
          name: 'Bob Other',
          email: 'other@example.com',
          role: 'USER',
          isVerifiedAgent: false,
          subscriptionTier: 'free',
          subscriptionExpiresAt: null,
        },
      ],
      [
        adminId.toString(),
        {
          _id: adminId,
          name: 'Carol Admin',
          email: 'admin@example.com',
          role: 'ADMIN',
          isVerifiedAgent: false,
          subscriptionTier: 'free',
          subscriptionExpiresAt: null,
        },
      ],
    ]);

    properties = new Map<string, MockPropertyDoc>([
      [
        propertyId.toString(),
        {
          _id: propertyId,
          title: 'Secret Colombo Penthouse',
          createdBy: ownerId,
          featured: false,
          featuredExpiresAt: null,
        },
      ],
    ]);

    payments = new Map<string, MockPaymentDoc>();

    jest.spyOn(User, 'findById').mockImplementation((id: unknown) => {
      const doc = users.get(String(id)) ?? null;
      return makeQueryResult(doc) as unknown as ReturnType<typeof User.findById>;
    });

    const applyPipelineSet = (doc: Record<string, unknown>, update: unknown) => {
      if (Array.isArray(update)) {
        for (const stage of update) {
          const setSpec = (stage as { $set?: Record<string, unknown> })?.$set;
          if (!setSpec) continue;
          for (const [key, expr] of Object.entries(setSpec)) {
            if (expr && typeof expr === 'object' && '$add' in (expr as Record<string, unknown>)) {
              const [maxExpr, durationMs] = (expr as { $add: [{ $max: [Date, { $ifNull: [string, Date] }] }, number] }).$add;
              const nowDate = maxExpr.$max[0];
              const fieldPath = maxExpr.$max[1].$ifNull[0].slice(1);
              const existing = doc[fieldPath] instanceof Date ? (doc[fieldPath] as Date).getTime() : 0;
              doc[key] = new Date(Math.max(nowDate.getTime(), existing) + durationMs);
            } else {
              doc[key] = expr;
            }
          }
        }
      } else if (update && typeof update === 'object') {
        const record = update as Record<string, unknown>;
        const fields = (record.$set as Record<string, unknown>) ?? record;
        Object.assign(doc, fields);
      }
    };

    jest.spyOn(User, 'findByIdAndUpdate').mockImplementation((async (id: unknown, update: unknown) => {
      const doc = users.get(String(id));
      if (!doc) return null;
      applyPipelineSet(doc as unknown as Record<string, unknown>, update);
      return doc;
    }) as unknown as typeof User.findByIdAndUpdate);

    jest.spyOn(Property, 'findById').mockImplementation((id: unknown) => {
      const doc = properties.get(String(id)) ?? null;
      return makeQueryResult(doc) as unknown as ReturnType<typeof Property.findById>;
    });

    jest.spyOn(Property, 'findByIdAndUpdate').mockImplementation((async (id: unknown, update: unknown) => {
      const doc = properties.get(String(id));
      if (!doc) return null;
      applyPipelineSet(doc as unknown as Record<string, unknown>, update);
      return doc;
    }) as unknown as typeof Property.findByIdAndUpdate);

    jest.spyOn(Payment, 'create').mockImplementation((async (data: Omit<MockPaymentDoc, '_id'>) => {
      const doc: MockPaymentDoc = {
        ...data,
        _id: new mongoose.Types.ObjectId(),
      };
      payments.set(doc.orderId, doc);
      return doc;
    }) as unknown as typeof Payment.create);

    jest.spyOn(Payment, 'findOne').mockImplementation((async (filter: { orderId?: string }) => {
      if (!filter.orderId) return null;
      return payments.get(filter.orderId) ?? null;
    }) as unknown as typeof Payment.findOne);

    const matchesFilter = (doc: MockPaymentDoc, filter: Record<string, unknown>): boolean => {
      if (typeof filter.status === 'string' && doc.status !== filter.status) {
        return false;
      }
      if (
        filter.status &&
        typeof filter.status === 'object' &&
        (filter.status as { $ne?: string }).$ne &&
        doc.status === (filter.status as { $ne?: string }).$ne
      ) {
        return false;
      }
      if (typeof filter.entitlementStatus === 'string' && doc.entitlementStatus !== filter.entitlementStatus) {
        return false;
      }
      if (
        filter.entitlementStatus &&
        typeof filter.entitlementStatus === 'object' &&
        Array.isArray((filter.entitlementStatus as { $in?: string[] }).$in) &&
        (!doc.entitlementStatus ||
          !(filter.entitlementStatus as { $in: string[] }).$in.includes(doc.entitlementStatus))
      ) {
        return false;
      }
      if (
        filter.entitlementClaimedAt &&
        typeof filter.entitlementClaimedAt === 'object' &&
        (filter.entitlementClaimedAt as { $lt?: Date }).$lt
      ) {
        const claimed = (doc as unknown as { entitlementClaimedAt?: Date }).entitlementClaimedAt;
        if (!(claimed instanceof Date) || claimed >= (filter.entitlementClaimedAt as { $lt: Date }).$lt) {
          return false;
        }
      }
      if (Array.isArray(filter.$or)) {
        return (filter.$or as Array<Record<string, unknown>>).some((clause) => matchesFilter(doc, clause));
      }
      return true;
    };

    jest.spyOn(Payment, 'findOneAndUpdate').mockImplementation((async (
      filter: Record<string, unknown>,
      update: { $set?: Record<string, unknown> }
    ) => {
      if (!filter.orderId) return null;
      const doc = payments.get(String(filter.orderId));
      if (!doc || !matchesFilter(doc, filter)) return null;

      if (update.$set) {
        Object.assign(doc, update.$set);
      }
      return { ...doc };
    }) as unknown as typeof Payment.findOneAndUpdate);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = originalEnv;
  });

  describe('Mongoose entitlement schema paths (SEC-005)', () => {
    it('defines entitlement and payment audit paths on schemas', () => {
      expect(Property.schema.path('featuredExpiresAt')).toBeDefined();
      expect(User.schema.path('isVerifiedAgent')).toBeDefined();
      expect(User.schema.path('subscriptionTier')).toBeDefined();
      expect(User.schema.path('subscriptionExpiresAt')).toBeDefined();
      expect(Payment.schema.path('paidAt')).toBeDefined();
      expect(Payment.schema.path('lastWebhookStatusCode')).toBeDefined();
      expect(Payment.schema.path('webhookProcessedAt')).toBeDefined();
      expect(Payment.schema.path('entitlementStatus')).toBeDefined();
      expect(Payment.schema.path('entitlementGrantedAt')).toBeDefined();
      expect(Payment.schema.path('sandbox')).toBeDefined();
    });
  });

  describe('Fail-closed PayHere configuration (SEC-002)', () => {
    it('returns 503 on checkout when PAYHERE_MERCHANT_ID is missing', async () => {
      delete process.env.PAYHERE_MERCHANT_ID;

      const res = await request(app)
        .post('/api/payments/checkout')
        .set('Authorization', `Bearer ${makeToken(ownerId)}`)
        .send({ packageId: 'featured_listing_7d', propertyId: propertyId.toString() });

      expect(res.status).toBe(503);
      expect(res.body.code).toBe('PAYMENT_NOT_CONFIGURED');
      expect(Payment.create).not.toHaveBeenCalled();
    });

    it('returns 503 on checkout when PAYHERE_MERCHANT_SECRET is missing', async () => {
      delete process.env.PAYHERE_MERCHANT_SECRET;

      const res = await request(app)
        .post('/api/payments/checkout')
        .set('Authorization', `Bearer ${makeToken(ownerId)}`)
        .send({ packageId: 'agent_pro_monthly' });

      expect(res.status).toBe(503);
      expect(res.body.code).toBe('PAYMENT_NOT_CONFIGURED');
    });

    it('returns 503 on webhook when PayHere credentials are missing', async () => {
      delete process.env.PAYHERE_MERCHANT_SECRET;

      const res = await request(app)
        .post('/api/payments/payhere-notify')
        .send({
          merchant_id: TEST_MERCHANT_ID,
          order_id: 'REQ_123_ABCDEF',
          payhere_amount: '2500.00',
          payhere_currency: 'LKR',
          status_code: '2',
          md5sig: 'A'.repeat(32),
        });

      expect(res.status).toBe(503);
      expect(res.body.code).toBe('PAYMENT_NOT_CONFIGURED');
    });

    it('returns 503 on checkout when FRONTEND_URL uses a disallowed protocol', async () => {
      process.env.FRONTEND_URL = 'javascript:alert(1)';

      const res = await request(app)
        .post('/api/payments/checkout')
        .set('Authorization', `Bearer ${makeToken(ownerId)}`)
        .send({ packageId: 'agent_pro_monthly' });

      expect(res.status).toBe(503);
      expect(res.body.code).toBe('PAYMENT_NOT_CONFIGURED');
    });
  });

  describe('Checkout ownership, validation, and hash generation (SEC-006)', () => {
    it('rejects checkout for another user property with 403 without leaking title', async () => {
      const res = await request(app)
        .post('/api/payments/checkout')
        .set('Authorization', `Bearer ${makeToken(otherUserId)}`)
        .send({ packageId: 'featured_listing_7d', propertyId: propertyId.toString() });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
      expect(JSON.stringify(res.body)).not.toContain('Secret Colombo Penthouse');
      expect(Payment.create).not.toHaveBeenCalled();
    });

    it('rejects missing propertyId for featured_listing package with 400 PROPERTY_REQUIRED', async () => {
      const res = await request(app)
        .post('/api/payments/checkout')
        .set('Authorization', `Bearer ${makeToken(ownerId)}`)
        .send({ packageId: 'featured_listing_7d' });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('PROPERTY_REQUIRED');
      expect(Payment.create).not.toHaveBeenCalled();
    });

    it('rejects propertyId for non-boost agent_pro_monthly package with 400 INVALID_REQUEST', async () => {
      const res = await request(app)
        .post('/api/payments/checkout')
        .set('Authorization', `Bearer ${makeToken(ownerId)}`)
        .send({ packageId: 'agent_pro_monthly', propertyId: propertyId.toString() });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_REQUEST');
      expect(Payment.create).not.toHaveBeenCalled();
    });

    it('rejects invalid MongoId for propertyId with 400', async () => {
      const res = await request(app)
        .post('/api/payments/checkout')
        .set('Authorization', `Bearer ${makeToken(ownerId)}`)
        .send({ packageId: 'featured_listing_7d', propertyId: 'not-a-valid-id' });

      expect(res.status).toBe(400);
    });

    it('rejects invalid phone number with 400', async () => {
      const res = await request(app)
        .post('/api/payments/checkout')
        .set('Authorization', `Bearer ${makeToken(ownerId)}`)
        .send({ packageId: 'agent_pro_monthly', phone: 'not-a-phone!' });

      expect(res.status).toBe(400);
    });

    it('allows checkout for own property with valid hash and crypto orderId', async () => {
      process.env.PAYHERE_SANDBOX = 'false';

      const res = await request(app)
        .post('/api/payments/checkout')
        .set('Authorization', `Bearer ${makeToken(ownerId)}`)
        .send({
          packageId: 'featured_listing_7d',
          propertyId: propertyId.toString(),
          phone: '  +94 77 123 4567  ',
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      const { orderId, payhereParams } = res.body.data;
      expect(orderId).toMatch(/^REQ_\d+_[0-9A-F]{12}$/);
      expect(payhereParams.sandbox).toBe(false);
      expect(payhereParams.merchant_id).toBe(TEST_MERCHANT_ID);
      expect(payhereParams.phone).toBe('+94 77 123 4567');
      expect(payhereParams.return_url).toBe(`https://frontend.example.com/payment/success?order_id=${orderId}`);
      expect(payhereParams.notify_url).toBe('https://backend.example.com/api/payments/payhere-notify');

      const expectedSecretHash = crypto
        .createHash('md5')
        .update(TEST_MERCHANT_SECRET)
        .digest('hex')
        .toUpperCase();
      const expectedHash = crypto
        .createHash('md5')
        .update(`${TEST_MERCHANT_ID}${orderId}2500.00LKR${expectedSecretHash}`)
        .digest('hex')
        .toUpperCase();
      expect(payhereParams.hash).toBe(expectedHash);
      expect(payments.get(orderId)?.sandbox).toBe(false);
    });

    it('allows ADMIN to initiate checkout for another user property', async () => {
      const res = await request(app)
        .post('/api/payments/checkout')
        .set('Authorization', `Bearer ${makeToken(adminId)}`)
        .send({ packageId: 'featured_listing_30d', propertyId: propertyId.toString() });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.payhereParams.amount).toBe('7500.00');
    });
  });

  describe('IPN webhook validation and atomic idempotency (SEC-003 / SEC-004)', () => {
    const orderId = 'REQ_1700000000000_AABBCCDDEEFF';

    function seedPendingBoost(existingFeaturedExpiresAt: Date | null = null): void {
      const prop = properties.get(propertyId.toString())!;
      prop.featured = Boolean(existingFeaturedExpiresAt);
      prop.featuredExpiresAt = existingFeaturedExpiresAt;
      payments.set(orderId, {
        _id: new mongoose.Types.ObjectId(),
        userId: ownerId,
        propertyId,
        orderId,
        amount: 2500,
        currency: 'LKR',
        packageType: 'featured_listing_7d',
        status: 'pending',
        paymentMethod: 'PAYHERE',
        customerDetails: { name: 'Alice Owner', email: 'owner@example.com' },
      });
    }

    function seedPendingAgentPro(): void {
      payments.set(orderId, {
        _id: new mongoose.Types.ObjectId(),
        userId: ownerId,
        orderId,
        amount: 15000,
        currency: 'LKR',
        packageType: 'agent_pro_monthly',
        status: 'pending',
        paymentMethod: 'PAYHERE',
        customerDetails: { name: 'Alice Owner', email: 'owner@example.com' },
      });
    }

    it('rejects webhook with missing required fields with 400', async () => {
      seedPendingBoost();
      const res = await request(app)
        .post('/api/payments/payhere-notify')
        .type('form')
        .send({ order_id: orderId, status_code: '2' });

      expect(res.status).toBe(400);
      expect(payments.get(orderId)?.status).toBe('pending');
    });

    it('rejects webhook with non-string numeric status_code with 400', async () => {
      seedPendingBoost();
      const sig = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '2',
      });
      const res = await request(app)
        .post('/api/payments/payhere-notify')
        .send({
          merchant_id: TEST_MERCHANT_ID,
          order_id: orderId,
          payhere_amount: '2500.00',
          payhere_currency: 'LKR',
          status_code: 2,
          md5sig: sig,
        });

      expect(res.status).toBe(400);
    });

    it('rejects webhook with wrong merchant_id with 400', async () => {
      seedPendingBoost();
      const sig = makePayHereMd5Sig({
        merchant_id: 'WRONG_ID',
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '2',
      });
      const res = await request(app)
        .post('/api/payments/payhere-notify')
        .type('form')
        .send({
          merchant_id: 'WRONG_ID',
          order_id: orderId,
          payhere_amount: '2500.00',
          payhere_currency: 'LKR',
          status_code: '2',
          md5sig: sig,
        });

      expect(res.status).toBe(400);
    });

    it('rejects webhook with invalid, short, or non-hex md5sig with 400 without logging untrusted order_id', async () => {
      seedPendingBoost();
      const infoSpy = jest.spyOn(logger, 'info');

      for (const badSig of ['0'.repeat(32), 'ABCD', 'Z'.repeat(32), ` ${'0'.repeat(32)}`]) {
        const res = await request(app)
          .post('/api/payments/payhere-notify')
          .type('form')
          .send({
            merchant_id: TEST_MERCHANT_ID,
            order_id: orderId,
            payhere_amount: '2500.00',
            payhere_currency: 'LKR',
            status_code: '2',
            md5sig: badSig,
          });
        expect(res.status).toBe(400);
      }

      expect(infoSpy).not.toHaveBeenCalled();
      expect(payments.get(orderId)?.status).toBe('pending');
    });

    it('rejects webhook with leading/trailing whitespace on signed fields with 400', async () => {
      seedPendingBoost();
      const sig = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '2',
      });
      const res = await request(app)
        .post('/api/payments/payhere-notify')
        .type('form')
        .send({
          merchant_id: TEST_MERCHANT_ID,
          order_id: ` ${orderId} `,
          payhere_amount: '2500.00',
          payhere_currency: 'LKR',
          status_code: '2',
          md5sig: sig,
        });

      expect(res.status).toBe(400);
      expect(payments.get(orderId)?.status).toBe('pending');
    });

    it('returns 404 when signed webhook references an unknown orderId', async () => {
      const unknownOrderId = 'REQ_9999999999999_DEADBEEF0000';
      const sig = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: unknownOrderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '2',
      });
      const res = await request(app)
        .post('/api/payments/payhere-notify')
        .type('form')
        .send({
          merchant_id: TEST_MERCHANT_ID,
          order_id: unknownOrderId,
          payhere_amount: '2500.00',
          payhere_currency: 'LKR',
          status_code: '2',
          md5sig: sig,
        });

      expect(res.status).toBe(404);
    });

    it('rejects webhook with unrecognized status_code with 400 even when signed', async () => {
      seedPendingBoost();
      const sig = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '99',
      });
      const res = await request(app)
        .post('/api/payments/payhere-notify')
        .type('form')
        .send({
          merchant_id: TEST_MERCHANT_ID,
          order_id: orderId,
          payhere_amount: '2500.00',
          payhere_currency: 'LKR',
          status_code: '99',
          md5sig: sig,
        });

      expect(res.status).toBe(400);
      expect(payments.get(orderId)?.status).toBe('pending');
    });

    it('rejects webhook with wrong currency with 400', async () => {
      seedPendingBoost();
      const sig = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'USD',
        status_code: '2',
      });
      const res = await request(app)
        .post('/api/payments/payhere-notify')
        .type('form')
        .send({
          merchant_id: TEST_MERCHANT_ID,
          order_id: orderId,
          payhere_amount: '2500.00',
          payhere_currency: 'USD',
          status_code: '2',
          md5sig: sig,
        });

      expect(res.status).toBe(400);
    });

    it('rejects webhook with wrong amount or non-2-decimal format with 400', async () => {
      seedPendingBoost();
      for (const badAmount of ['2499.00', '2500.01', '2500.000', '2500', '2500.0', 'abc']) {
        const sig = makePayHereMd5Sig({
          merchant_id: TEST_MERCHANT_ID,
          order_id: orderId,
          payhere_amount: badAmount,
          payhere_currency: 'LKR',
          status_code: '2',
        });
        const res = await request(app)
          .post('/api/payments/payhere-notify')
          .type('form')
          .send({
            merchant_id: TEST_MERCHANT_ID,
            order_id: orderId,
            payhere_amount: badAmount,
            payhere_currency: 'LKR',
            status_code: '2',
            md5sig: sig,
          });
        expect(res.status).toBe(400);
      }
      expect(payments.get(orderId)?.status).toBe('pending');
    });

    it('accepts valid signed webhook with lowercase md5sig and extends property boost from existing expiry', async () => {
      const existingExpiry = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
      seedPendingBoost(existingExpiry);

      const sigLower = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '2',
      }).toLowerCase();

      const res = await request(app)
        .post('/api/payments/payhere-notify')
        .type('form')
        .send({
          merchant_id: TEST_MERCHANT_ID,
          order_id: orderId,
          payhere_amount: '2500.00',
          payhere_currency: 'LKR',
          status_code: '2',
          payment_id: 'PH-12345',
          md5sig: sigLower,
        });

      expect(res.status).toBe(200);
      const updatedPayment = payments.get(orderId)!;
      expect(updatedPayment.status).toBe('completed');
      expect(updatedPayment.payherePaymentId).toBe('PH-12345');
      expect(updatedPayment.paidAt).toBeInstanceOf(Date);
      expect(updatedPayment.lastWebhookStatusCode).toBe('2');
      expect(updatedPayment.entitlementStatus).toBe('granted');
      expect(updatedPayment.entitlementGrantedAt).toBeInstanceOf(Date);

      const updatedProperty = properties.get(propertyId.toString())!;
      expect(updatedProperty.featured).toBe(true);
      const expectedMinMs = existingExpiry.getTime() + 7 * 24 * 60 * 60 * 1000 - 1000;
      expect(updatedProperty.featuredExpiresAt!.getTime()).toBeGreaterThanOrEqual(expectedMinMs);
    });

    it('upgrades user to Agent Pro with subscriptionExpiresAt on valid uppercase webhook', async () => {
      seedPendingAgentPro();
      const sigUpper = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '15000.00',
        payhere_currency: 'LKR',
        status_code: '2',
      });

      const res = await request(app)
        .post('/api/payments/payhere-notify')
        .type('form')
        .send({
          merchant_id: TEST_MERCHANT_ID,
          order_id: orderId,
          payhere_amount: '15000.00',
          payhere_currency: 'LKR',
          status_code: '2',
          payment_id: 'PH-PRO-99',
          md5sig: sigUpper,
        });

      expect(res.status).toBe(200);
      const upgradedUser = users.get(ownerId.toString())!;
      expect(upgradedUser.isVerifiedAgent).toBe(true);
      expect(upgradedUser.subscriptionTier).toBe('pro');
      expect(upgradedUser.subscriptionExpiresAt).toBeInstanceOf(Date);
      const minExpiry = Date.now() + 29 * 24 * 60 * 60 * 1000;
      expect(upgradedUser.subscriptionExpiresAt!.getTime()).toBeGreaterThan(minExpiry);
    });

    it('ignores propertyId on notify when packageType is agent_pro_monthly', async () => {
      payments.set(orderId, {
        _id: new mongoose.Types.ObjectId(),
        userId: ownerId,
        propertyId,
        orderId,
        amount: 15000,
        currency: 'LKR',
        packageType: 'agent_pro_monthly',
        status: 'pending',
        paymentMethod: 'PAYHERE',
        customerDetails: { name: 'Alice Owner', email: 'owner@example.com' },
      });
      const sig = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '15000.00',
        payhere_currency: 'LKR',
        status_code: '2',
      });

      const res = await request(app)
        .post('/api/payments/payhere-notify')
        .type('form')
        .send({
          merchant_id: TEST_MERCHANT_ID,
          order_id: orderId,
          payhere_amount: '15000.00',
          payhere_currency: 'LKR',
          status_code: '2',
          md5sig: sig,
        });

      expect(res.status).toBe(200);
      expect(Property.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(properties.get(propertyId.toString())?.featured).toBe(false);
      expect(users.get(ownerId.toString())?.subscriptionTier).toBe('pro');
      expect(payments.get(orderId)?.entitlementStatus).toBe('granted');
    });

    it('marks entitlementStatus failed on write error and grants entitlement cleanly on retry', async () => {
      seedPendingBoost();
      const sig = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '2',
      });
      const payload = {
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '2',
        payment_id: 'PH-RETRY-1',
        md5sig: sig,
      };

      jest
        .spyOn(Property, 'findByIdAndUpdate')
        .mockRejectedValueOnce(new Error('Transient DB write failure'));

      const firstRes = await request(app)
        .post('/api/payments/payhere-notify')
        .type('form')
        .send(payload);

      expect(firstRes.status).toBe(500);
      expect(payments.get(orderId)?.status).toBe('completed');
      expect(payments.get(orderId)?.entitlementStatus).toBe('failed');
      expect(properties.get(propertyId.toString())?.featured).toBe(false);

      // Retry automatically uses the default beforeEach mockImplementation
      const retryRes = await request(app)
        .post('/api/payments/payhere-notify')
        .type('form')
        .send(payload);

      expect(retryRes.status).toBe(200);
      expect(payments.get(orderId)?.entitlementStatus).toBe('granted');
      expect(payments.get(orderId)?.entitlementGrantedAt).toBeInstanceOf(Date);
      expect(properties.get(propertyId.toString())?.featured).toBe(true);
    });

    it('marks entitlementStatus failed when entitlement target entity no longer exists', async () => {
      seedPendingBoost();
      properties.delete(propertyId.toString());
      const sig = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '2',
      });

      const res = await request(app)
        .post('/api/payments/payhere-notify')
        .type('form')
        .send({
          merchant_id: TEST_MERCHANT_ID,
          order_id: orderId,
          payhere_amount: '2500.00',
          payhere_currency: 'LKR',
          status_code: '2',
          md5sig: sig,
        });

      expect(res.status).toBe(500);
      expect(payments.get(orderId)?.status).toBe('completed');
      expect(payments.get(orderId)?.entitlementStatus).toBe('failed');
    });

    it('grants entitlement exactly once on duplicate and concurrent success replays', async () => {
      seedPendingBoost();
      const sig = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '2',
      });
      const payload = {
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '2',
        payment_id: 'PH-CONC-1',
        md5sig: sig,
      };

      const [r1, r2] = await Promise.all([
        request(app).post('/api/payments/payhere-notify').type('form').send(payload),
        request(app).post('/api/payments/payhere-notify').type('form').send(payload),
      ]);
      const r3 = await request(app).post('/api/payments/payhere-notify').type('form').send(payload);

      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r3.status).toBe(200);
      expect(Property.findByIdAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('never downgrades a completed payment on out-of-order pending, cancelled, failed, or chargeback webhooks and warns on -3', async () => {
      seedPendingBoost();
      const warnSpy = jest.spyOn(logger, 'warn');
      const successSig = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '2',
      });
      await request(app).post('/api/payments/payhere-notify').type('form').send({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '2',
        payment_id: 'PH-DONE',
        md5sig: successSig,
      });

      for (const lateStatus of ['0', '-1', '-2', '-3']) {
        const sig = makePayHereMd5Sig({
          merchant_id: TEST_MERCHANT_ID,
          order_id: orderId,
          payhere_amount: '2500.00',
          payhere_currency: 'LKR',
          status_code: lateStatus,
        });
        const res = await request(app).post('/api/payments/payhere-notify').type('form').send({
          merchant_id: TEST_MERCHANT_ID,
          order_id: orderId,
          payhere_amount: '2500.00',
          payhere_currency: 'LKR',
          status_code: lateStatus,
          md5sig: sig,
        });
        expect(res.status).toBe(200);
        expect(payments.get(orderId)?.status).toBe('completed');
      }

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('chargeback (-3)'));
    });

    it('does not overwrite cancelled or failed payments on late pending (0) webhook', async () => {
      for (const initialStatus of ['cancelled', 'failed'] as const) {
        const testOrderId = `REQ_LATE_PENDING_${initialStatus.toUpperCase()}`;
        payments.set(testOrderId, {
          _id: new mongoose.Types.ObjectId(),
          userId: ownerId,
          propertyId,
          orderId: testOrderId,
          amount: 2500,
          currency: 'LKR',
          packageType: 'featured_listing_7d',
          status: initialStatus,
          paymentMethod: 'PAYHERE',
          customerDetails: { name: 'Alice Owner', email: 'owner@example.com' },
        });
        const sig = makePayHereMd5Sig({
          merchant_id: TEST_MERCHANT_ID,
          order_id: testOrderId,
          payhere_amount: '2500.00',
          payhere_currency: 'LKR',
          status_code: '0',
        });
        const res = await request(app).post('/api/payments/payhere-notify').type('form').send({
          merchant_id: TEST_MERCHANT_ID,
          order_id: testOrderId,
          payhere_amount: '2500.00',
          payhere_currency: 'LKR',
          status_code: '0',
          md5sig: sig,
        });
        expect(res.status).toBe(200);
        expect(payments.get(testOrderId)?.status).toBe(initialStatus);
      }
    });

    it('maps -1 to cancelled and -2/-3 to failed on pending payments', async () => {
      seedPendingBoost();
      const cancelSig = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '-1',
      });
      const resCancel = await request(app).post('/api/payments/payhere-notify').type('form').send({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '-1',
        md5sig: cancelSig,
      });
      expect(resCancel.status).toBe(200);
      expect(payments.get(orderId)?.status).toBe('cancelled');

      const failSig = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '-2',
      });
      const resFail = await request(app).post('/api/payments/payhere-notify').type('form').send({
        merchant_id: TEST_MERCHANT_ID,
        order_id: orderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '-2',
        md5sig: failSig,
      });
      expect(resFail.status).toBe(200);
      expect(payments.get(orderId)?.status).toBe('failed');

      const chargebackOrderId = 'REQ_1700000000001_CHARGEBACK01';
      payments.set(chargebackOrderId, {
        _id: new mongoose.Types.ObjectId(),
        userId: ownerId,
        propertyId,
        orderId: chargebackOrderId,
        amount: 2500,
        currency: 'LKR',
        packageType: 'featured_listing_7d',
        status: 'pending',
        paymentMethod: 'PAYHERE',
        customerDetails: { name: 'Alice Owner', email: 'owner@example.com' },
      });
      const cbSig = makePayHereMd5Sig({
        merchant_id: TEST_MERCHANT_ID,
        order_id: chargebackOrderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '-3',
      });
      const resCb = await request(app).post('/api/payments/payhere-notify').type('form').send({
        merchant_id: TEST_MERCHANT_ID,
        order_id: chargebackOrderId,
        payhere_amount: '2500.00',
        payhere_currency: 'LKR',
        status_code: '-3',
        md5sig: cbSig,
      });
      expect(resCb.status).toBe(200);
      expect(payments.get(chargebackOrderId)?.status).toBe('failed');
    });
  });
});
