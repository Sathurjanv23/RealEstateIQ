import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';

const TEST_JWT_SECRET = 'test-secret-for-my-properties-unit-tests';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

jest.mock('../models/Property', () => ({
  Property: {
    find: jest.fn(),
    countDocuments: jest.fn(),
  },
}));

jest.mock('../models/User', () => ({
  User: {
    findById: jest.fn(),
  },
}));

import app from '../app';
import { Property } from '../models/Property';
import { User } from '../models/User';

const mockedProperty = Property as jest.Mocked<typeof Property>;
const mockedUser = User as jest.Mocked<typeof User>;

const OWNER_ID = new mongoose.Types.ObjectId().toString();
const OTHER_ID = new mongoose.Types.ObjectId().toString();
const ownerToken = jwt.sign({ userId: OWNER_ID }, TEST_JWT_SECRET, { expiresIn: '1h' });

describe('GET /api/properties/mine (owner scoping)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedUser.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({
        _id: OWNER_ID,
        name: 'Owner',
        email: 'owner@example.com',
        role: 'USER',
      }),
    } as unknown as ReturnType<typeof User.findById>);
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/properties/mine');
    expect(res.status).toBe(401);
    expect(mockedProperty.find).not.toHaveBeenCalled();
  });

  it('queries strictly by authenticated user createdBy and ignores spoofed params', async () => {
    const leanMock = jest.fn().mockResolvedValue([{ _id: 'p1', title: 'My Villa', createdBy: OWNER_ID }]);
    const limitMock = jest.fn().mockReturnValue({ lean: leanMock });
    const skipMock = jest.fn().mockReturnValue({ limit: limitMock });
    const sortMock = jest.fn().mockReturnValue({ skip: skipMock });
    mockedProperty.find.mockReturnValue({ sort: sortMock } as unknown as ReturnType<typeof Property.find>);
    mockedProperty.countDocuments.mockResolvedValue(1);

    const res = await request(app)
      .get(`/api/properties/mine?createdBy=${OTHER_ID}&limit=500`)
      .set('Authorization', `Bearer ${ownerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockedProperty.find).toHaveBeenCalledWith({ createdBy: OWNER_ID });
    expect(mockedProperty.countDocuments).toHaveBeenCalledWith({ createdBy: OWNER_ID });
    expect(limitMock).toHaveBeenCalledWith(50);
    expect(res.body.data.properties).toHaveLength(1);
  });
});
