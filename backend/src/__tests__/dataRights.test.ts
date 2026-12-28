import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import crypto from 'crypto';

const TEST_SECRET = crypto.randomBytes(24).toString('hex');
process.env.JWT_SECRET = TEST_SECRET;
process.env.NODE_ENV = 'test';

jest.mock('../models/User', () => ({
  User: {
    findById: jest.fn(),
    findOneAndDelete: jest.fn(),
  },
}));
jest.mock('../models/SavedProperty', () => ({
  SavedProperty: { find: jest.fn(), deleteMany: jest.fn() },
}));
jest.mock('../models/Prediction', () => ({
  Prediction: { find: jest.fn(), deleteMany: jest.fn() },
}));
jest.mock('../models/Property', () => ({
  Property: { find: jest.fn(), updateMany: jest.fn() },
}));
jest.mock('../models/Offer', () => ({
  Offer: { find: jest.fn(), updateMany: jest.fn() },
}));
jest.mock('../models/RentalApplication', () => ({
  RentalApplication: { find: jest.fn(), updateMany: jest.fn() },
}));
jest.mock('../models/Inquiry', () => ({
  Inquiry: { updateMany: jest.fn() },
}));
jest.mock('../models/Payment', () => ({
  Payment: { find: jest.fn(), updateMany: jest.fn() },
}));
jest.mock('../models/Otp', () => ({
  Otp: { deleteMany: jest.fn() },
}));
jest.mock('../utils/auditLogger', () => ({
  audit: jest.fn().mockResolvedValue(undefined),
}));

import app from '../app';
import { User } from '../models/User';
import { SavedProperty } from '../models/SavedProperty';
import { Prediction } from '../models/Prediction';
import { Property } from '../models/Property';
import { Offer } from '../models/Offer';
import { RentalApplication } from '../models/RentalApplication';
import { Payment } from '../models/Payment';
import { Inquiry } from '../models/Inquiry';
import { Otp } from '../models/Otp';
import { DELETE_ACCOUNT_CONFIRMATION } from '../controllers/authController';

const USER_ID = new mongoose.Types.ObjectId().toString();
const userToken = jwt.sign({ userId: USER_ID }, TEST_SECRET, { algorithm: 'HS256', expiresIn: '1h' });

function mockLeanList(model: { find: jest.Mock }, rows: unknown[]) {
  model.find.mockReturnValue({ lean: jest.fn().mockResolvedValue(rows) });
}

describe('Data Rights Endpoints (REIQ-093)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('rejects unauthenticated GET /api/auth/export-data and DELETE /api/auth/me with 401', async () => {
    const [expRes, delRes] = await Promise.all([
      request(app).get('/api/auth/export-data'),
      request(app).delete('/api/auth/me'),
    ]);
    expect(expRes.status).toBe(401);
    expect(delRes.status).toBe(401);
  });

  it('exports authenticated user data without passwordHash or raw payment metadata', async () => {
    (User.findById as jest.Mock).mockReturnValue({
      select: jest.fn().mockResolvedValue({
        _id: USER_ID,
        name: 'Alice',
        email: 'alice@example.com',
        role: 'USER',
        passwordHash: 'should-never-appear',
        createdAt: new Date('2026-01-01'),
      }),
    });
    mockLeanList(SavedProperty as unknown as { find: jest.Mock }, [{ propertyId: 'p1' }]);
    mockLeanList(Prediction as unknown as { find: jest.Mock }, [{ predictedPrice: 20000000 }]);
    mockLeanList(Property as unknown as { find: jest.Mock }, []);
    mockLeanList(Offer as unknown as { find: jest.Mock }, []);
    mockLeanList(RentalApplication as unknown as { find: jest.Mock }, []);
    const paymentSelect = jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue([{ orderId: 'ORD-1', amount: 2500, currency: 'LKR' }]),
    });
    (Payment.find as jest.Mock).mockReturnValue({ select: paymentSelect });

    const res = await request(app)
      .get('/api/auth/export-data')
      .set('Authorization', `Bearer ${userToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain('should-never-appear');
    expect(res.body.data.profile.passwordHash).toBeUndefined();
    expect(res.body.data.payments).toHaveLength(1);
    expect(paymentSelect).toHaveBeenCalledWith(
      'orderId amount currency packageType status entitlementStatus paidAt createdAt'
    );
  });

  it('requires valid current password to delete password-based account', async () => {
    const baseUser = {
      _id: USER_ID,
      email: 'alice@example.com',
      role: 'USER',
    };
    const comparePassword = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    (User.findById as jest.Mock).mockImplementation(() => ({
      select: jest.fn().mockResolvedValue({
        ...baseUser,
        passwordHash: 'hashed',
        comparePassword,
      }),
    }));
    (SavedProperty.deleteMany as jest.Mock).mockResolvedValue({ deletedCount: 1 });
    (Prediction.deleteMany as jest.Mock).mockResolvedValue({ deletedCount: 2 });
    (Otp.deleteMany as jest.Mock).mockResolvedValue({ deletedCount: 0 });
    (Offer.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 1 });
    (RentalApplication.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 1 });
    (Inquiry.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 1 });
    (Property.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 1 });
    (Payment.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 1 });
    (User.findOneAndDelete as jest.Mock).mockResolvedValue(baseUser);

    // Wrong password -> 401
    const badRes = await request(app)
      .delete('/api/auth/me')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ password: 'wrong-password' });
    expect(badRes.status).toBe(401);
    expect(User.findOneAndDelete).not.toHaveBeenCalled();

    // Correct password -> 200 and cleans PII across all collections
    const okRes = await request(app)
      .delete('/api/auth/me')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ password: 'correct-password' });
    expect(okRes.status).toBe(200);
    expect(User.findOneAndDelete).toHaveBeenCalledWith({ _id: USER_ID });
    expect(SavedProperty.deleteMany).toHaveBeenCalledWith({ userId: USER_ID });
    expect(Prediction.deleteMany).toHaveBeenCalledWith({ userId: USER_ID });
    expect(Offer.updateMany).toHaveBeenCalledWith(
      { buyerId: USER_ID },
      {
        $set: {
          buyerName: '[DELETED]',
          buyerEmail: 'deleted@invalid.local',
          buyerPhone: '[DELETED]',
          termsMessage: '',
        },
      }
    );
    expect(RentalApplication.updateMany).toHaveBeenCalledWith(
      { tenantId: USER_ID },
      {
        $set: {
          fullName: '[DELETED]',
          email: 'deleted@invalid.local',
          phone: '[DELETED]',
          employerOrBusinessName: '',
          additionalNotes: '',
        },
      }
    );
    expect(Inquiry.updateMany).toHaveBeenCalledWith(
      { email: 'alice@example.com' },
      {
        $set: {
          name: '[DELETED]',
          email: 'deleted@invalid.local',
          phone: '[DELETED]',
          preferredDate: '',
          message: '',
        },
      }
    );
    expect(Property.updateMany).toHaveBeenCalledWith(
      { createdBy: USER_ID },
      { $set: { status: 'rejected' } }
    );
    expect(Payment.updateMany).toHaveBeenCalledWith(
      { userId: USER_ID },
      { $set: { customerDetails: { name: '[DELETED]', email: 'deleted@invalid.local' } } }
    );
  });

  it('requires explicit confirmation phrase for OAuth-only account deletion', async () => {
    (User.findById as jest.Mock).mockImplementation(() => ({
      select: jest.fn().mockResolvedValue({
        _id: USER_ID,
        email: 'oauth@example.com',
        role: 'USER',
        googleId: 'g-123',
      }),
    }));
    (SavedProperty.deleteMany as jest.Mock).mockResolvedValue({ deletedCount: 0 });
    (Prediction.deleteMany as jest.Mock).mockResolvedValue({ deletedCount: 0 });
    (Otp.deleteMany as jest.Mock).mockResolvedValue({ deletedCount: 0 });
    (Offer.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 0 });
    (RentalApplication.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 0 });
    (Inquiry.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 0 });
    (Property.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 0 });
    (Payment.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 0 });
    (User.findOneAndDelete as jest.Mock).mockResolvedValue({ _id: USER_ID });

    const missingRes = await request(app)
      .delete('/api/auth/me')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ confirmation: 'yes' });
    expect(missingRes.status).toBe(400);
    expect(missingRes.body.code).toBe('CONFIRMATION_REQUIRED');
    expect(User.findOneAndDelete).not.toHaveBeenCalled();

    const okRes = await request(app)
      .delete('/api/auth/me')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ confirmation: DELETE_ACCOUNT_CONFIRMATION });
    expect(okRes.status).toBe(200);
    expect(User.findOneAndDelete).toHaveBeenCalledWith({ _id: USER_ID });
  });
});
