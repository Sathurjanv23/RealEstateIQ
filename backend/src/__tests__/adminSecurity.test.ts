import request from 'supertest';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

const TEST_SECRET = 'admin-security-test-secret-0123456789abcdef';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = TEST_SECRET;

jest.mock('../models/User', () => ({
  User: {
    findById: jest.fn(),
    find: jest.fn(),
    countDocuments: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    findByIdAndDelete: jest.fn(),
  },
}));

jest.mock('../models/MlModel', () => ({
  MlModel: {
    find: jest.fn(),
    findOne: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    updateMany: jest.fn(),
  },
}));

jest.mock('../models/AuditLog', () => ({
  AuditLog: {
    find: jest.fn(),
    countDocuments: jest.fn(),
    create: jest.fn(),
  },
}));

jest.mock('../utils/auditLogger', () => ({
  audit: jest.fn().mockResolvedValue(undefined),
}));

import app from '../app';
import { User } from '../models/User';
import { MlModel } from '../models/MlModel';
import { AuditLog } from '../models/AuditLog';

const adminId = new mongoose.Types.ObjectId().toString();
const userId = new mongoose.Types.ObjectId().toString();
const modelId = new mongoose.Types.ObjectId().toString();
const adminToken = jwt.sign({ userId: adminId }, TEST_SECRET, { algorithm: 'HS256' });
const userToken = jwt.sign({ userId }, TEST_SECRET, { algorithm: 'HS256' });

describe('Admin controller hardening (REIQ-048 / REIQ-049)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (User.findById as jest.Mock).mockImplementation((id: string) => ({
      select: jest.fn().mockResolvedValue(
        id === adminId
          ? { _id: new mongoose.Types.ObjectId(adminId), name: 'Admin', email: 'admin@test.lk', role: 'ADMIN' }
          : { _id: new mongoose.Types.ObjectId(userId), name: 'User', email: 'user@test.lk', role: 'USER' }
      ),
    }));
  });

  it('rejects non-admin users on admin routes with 403', async () => {
    const res = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${userToken}`);
    expect(res.status).toBe(403);
  });

  it('rejects malformed ObjectIds on admin routes with 400 INVALID_ID', async () => {
    const roleRes = await request(app)
      .put('/api/admin/users/not-an-id/role')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'ADMIN' });
    expect(roleRes.status).toBe(400);
    expect(roleRes.body.code).toBe('INVALID_ID');

    const deleteRes = await request(app)
      .delete('/api/admin/users/not-an-id')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(deleteRes.status).toBe(400);
    expect(deleteRes.body.code).toBe('INVALID_ID');

    const modelRes = await request(app)
      .put('/api/admin/models/not-an-id/status')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'production' });
    expect(modelRes.status).toBe(400);
    expect(modelRes.body.code).toBe('INVALID_ID');
  });

  it('clamps NaN and huge pagination safely on audit logs', async () => {
    const limitMock = jest.fn().mockResolvedValue([]);
    const skipMock = jest.fn().mockReturnValue({ limit: limitMock });
    const sortMock = jest.fn().mockReturnValue({ skip: skipMock });
    const populateMock = jest.fn().mockReturnValue({ sort: sortMock });
    (AuditLog.find as jest.Mock).mockReturnValue({ populate: populateMock });
    (AuditLog.countDocuments as jest.Mock).mockResolvedValue(0);

    const res = await request(app)
      .get('/api/admin/audit-logs?page=abc&limit=99999')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.pagination.page).toBe(1);
    expect(res.body.data.pagination.limit).toBe(100);
    expect(skipMock).toHaveBeenCalledWith(0);
    expect(limitMock).toHaveBeenCalledWith(100);
  });

  it('archives previously production models when promoting a model to production', async () => {
    const promoted = { _id: new mongoose.Types.ObjectId(modelId), version: 'GB-v2.0', status: 'production' };
    (MlModel.findByIdAndUpdate as jest.Mock).mockResolvedValue(promoted);
    (MlModel.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 1 });

    const res = await request(app)
      .put(`/api/admin/models/${modelId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'production' });

    expect(res.status).toBe(200);
    expect(MlModel.updateMany).toHaveBeenCalledWith(
      { _id: { $ne: promoted._id }, status: 'production' },
      { $set: { status: 'archived' } }
    );
  });
});
