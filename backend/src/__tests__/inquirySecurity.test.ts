import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';

const TEST_JWT_SECRET = 'test-secret-for-inquiry-security-unit-tests';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

jest.mock('../models/Inquiry', () => {
  const statuses = ['new', 'contacted', 'resolved', 'cancelled'] as const;
  return {
    INQUIRY_STATUSES: statuses,
    Inquiry: {
      create: jest.fn(),
      find: jest.fn(),
      countDocuments: jest.fn(),
      findByIdAndUpdate: jest.fn(),
      findByIdAndDelete: jest.fn(),
    },
  };
});

jest.mock('../models/Property', () => ({
  Property: {
    findOne: jest.fn(),
  },
}));

jest.mock('../models/User', () => ({
  User: {
    findById: jest.fn(),
  },
}));

jest.mock('../services/emailService', () => ({
  emailService: {
    sendInquiryNotification: jest.fn().mockResolvedValue(true),
  },
}));

import app from '../app';
import { Inquiry } from '../models/Inquiry';
import { Property } from '../models/Property';
import { User } from '../models/User';
import { emailService } from '../services/emailService';

const mockedInquiry = Inquiry as jest.Mocked<typeof Inquiry>;
const mockedProperty = Property as jest.Mocked<typeof Property>;
const mockedUser = User as jest.Mocked<typeof User>;
const mockedEmailService = emailService as jest.Mocked<typeof emailService>;

const ADMIN_ID = new mongoose.Types.ObjectId().toString();
const USER_ID = new mongoose.Types.ObjectId().toString();
const PROPERTY_ID = new mongoose.Types.ObjectId().toString();
const OWNER_ID = new mongoose.Types.ObjectId();
const INQUIRY_ID = new mongoose.Types.ObjectId().toString();

const adminToken = jwt.sign({ userId: ADMIN_ID }, TEST_JWT_SECRET, { expiresIn: '1h' });
const userToken = jwt.sign({ userId: USER_ID }, TEST_JWT_SECRET, { expiresIn: '1h' });

const sampleInquiry = {
  _id: INQUIRY_ID,
  propertyId: PROPERTY_ID,
  propertyName: 'Luxury Villa in Galle',
  propertyLocation: 'Galle',
  name: 'Jane Doe',
  phone: '+94 77 123 4567',
  email: 'jane@example.com',
  preferredDate: '2026-12-29',
  message: 'Would like to schedule a morning visit.',
  status: 'new',
};

function setupFindMock(rows: unknown[]) {
  const limitMock = jest.fn().mockResolvedValue(rows);
  const skipMock = jest.fn().mockReturnValue({ limit: limitMock });
  const sortMock = jest.fn().mockReturnValue({ skip: skipMock });
  mockedInquiry.find.mockReturnValue({ sort: sortMock } as unknown as ReturnType<typeof Inquiry.find>);
  return { sortMock, skipMock, limitMock };
}

function setupPropertyFindByIdMock(result: unknown) {
  const leanMock = jest.fn().mockResolvedValue(result);
  const selectMock = jest.fn().mockReturnValue({ lean: leanMock });
  mockedProperty.findOne.mockReturnValue({
    select: selectMock,
  } as unknown as ReturnType<typeof Property.findOne>);
}

describe('Inquiry Security & Validation (offline unit tests)', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockedUser.findById.mockImplementation((id: unknown) => {
      const mockRecord =
        id === ADMIN_ID
          ? { _id: ADMIN_ID, name: 'Admin', email: 'admin@example.com', role: 'ADMIN' }
          : id === USER_ID
            ? { _id: USER_ID, name: 'User', email: 'user@example.com', role: 'USER' }
            : null;
      return {
        select: jest.fn().mockResolvedValue(mockRecord),
      } as unknown as ReturnType<typeof User.findById>;
    });

    setupPropertyFindByIdMock({
      createdBy: OWNER_ID,
      title: 'Luxury Villa in Galle',
      location: 'Galle',
    });
    mockedEmailService.sendInquiryNotification.mockResolvedValue(true);
  });

  describe('Authentication (401)', () => {
    it('rejects unauthenticated GET /api/inquiries with 401', async () => {
      const res = await request(app).get('/api/inquiries');
      expect(res.status).toBe(401);
      expect(mockedInquiry.find).not.toHaveBeenCalled();
    });

    it('rejects unauthenticated PATCH /api/inquiries/:id/status with 401', async () => {
      const res = await request(app)
        .patch(`/api/inquiries/${INQUIRY_ID}/status`)
        .send({ status: 'contacted' });
      expect(res.status).toBe(401);
      expect(mockedInquiry.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('rejects unauthenticated DELETE /api/inquiries/:id with 401', async () => {
      const res = await request(app).delete(`/api/inquiries/${INQUIRY_ID}`);
      expect(res.status).toBe(401);
      expect(mockedInquiry.findByIdAndDelete).not.toHaveBeenCalled();
    });
  });

  describe('Role-Based Access Control (403 for USER)', () => {
    it('forbids USER role from GET /api/inquiries (PII protection)', async () => {
      const res = await request(app)
        .get('/api/inquiries')
        .set('Authorization', `Bearer ${userToken}`);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
      expect(mockedInquiry.find).not.toHaveBeenCalled();
    });

    it('forbids USER role from PATCH /api/inquiries/:id/status', async () => {
      const res = await request(app)
        .patch(`/api/inquiries/${INQUIRY_ID}/status`)
        .set('Authorization', `Bearer ${userToken}`)
        .send({ status: 'resolved' });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
      expect(mockedInquiry.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('forbids USER role from DELETE /api/inquiries/:id', async () => {
      const res = await request(app)
        .delete(`/api/inquiries/${INQUIRY_ID}`)
        .set('Authorization', `Bearer ${userToken}`);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
      expect(mockedInquiry.findByIdAndDelete).not.toHaveBeenCalled();
    });
  });

  describe('Authorized ADMIN access (200)', () => {
    it('allows ADMIN to GET /api/inquiries', async () => {
      setupFindMock([sampleInquiry]);
      mockedInquiry.countDocuments.mockResolvedValue(1);

      const res = await request(app)
        .get('/api/inquiries')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.inquiries).toHaveLength(1);
      expect(res.body.data.pagination).toEqual({
        page: 1,
        limit: 20,
        total: 1,
        pages: 1,
      });
    });

    it('allows ADMIN to PATCH /api/inquiries/:id/status', async () => {
      mockedInquiry.findByIdAndUpdate.mockResolvedValue({
        ...sampleInquiry,
        status: 'contacted',
      } as unknown as Awaited<ReturnType<typeof Inquiry.findByIdAndUpdate>>);

      const res = await request(app)
        .patch(`/api/inquiries/${INQUIRY_ID}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'contacted' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.inquiry.status).toBe('contacted');
      expect(mockedInquiry.findByIdAndUpdate).toHaveBeenCalledWith(
        INQUIRY_ID,
        { $set: { status: 'contacted' } },
        { new: true, runValidators: true }
      );
    });

    it('allows ADMIN to DELETE /api/inquiries/:id', async () => {
      mockedInquiry.findByIdAndDelete.mockResolvedValue(
        sampleInquiry as unknown as Awaited<ReturnType<typeof Inquiry.findByIdAndDelete>>
      );

      const res = await request(app)
        .delete(`/api/inquiries/${INQUIRY_ID}`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(mockedInquiry.findByIdAndDelete).toHaveBeenCalledWith(INQUIRY_ID);
    });
  });

  describe('Public POST /api/inquiries & input validation (400)', () => {
    it('allows valid public submission, derives metadata from DB, and hides propertyOwnerId from response', async () => {
      setupPropertyFindByIdMock({
        createdBy: OWNER_ID,
        title: 'Luxury Villa in Galle',
        location: 'Galle',
      });
      mockedInquiry.create.mockResolvedValue({
        ...sampleInquiry,
        propertyOwnerId: OWNER_ID,
      } as unknown as Awaited<ReturnType<typeof Inquiry.create>>);

      const res = await request(app).post('/api/inquiries').send({
        propertyId: PROPERTY_ID,
        propertyName: 'Spoofed Title',
        propertyLocation: 'Spoofed Location',
        name: 'Jane Doe',
        phone: '+94 77 123 4567',
        email: '  Jane@Example.com  ',
        preferredDate: '2026-12-29',
        message: 'Would like to schedule a morning visit.',
      });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.inquiry.propertyOwnerId).toBeUndefined();
      expect(mockedInquiry.create).toHaveBeenCalledWith(
        expect.objectContaining({
          propertyId: PROPERTY_ID,
          propertyOwnerId: OWNER_ID,
          propertyName: 'Luxury Villa in Galle',
          propertyLocation: 'Galle',
          email: 'jane@example.com',
        })
      );
    });

    it('rejects POST /api/inquiries with invalid propertyId, short name, short phone, or invalid email', async () => {
      const badPayloads = [
        { propertyId: 'not-a-mongo-id', propertyName: 'Villa', name: 'Jane', phone: '0771234567' },
        { propertyId: PROPERTY_ID, propertyName: 'A', name: 'Jane', phone: '0771234567' },
        { propertyId: PROPERTY_ID, propertyName: 'Villa', name: 'J', phone: '0771234567' },
        { propertyId: PROPERTY_ID, propertyName: 'Villa', name: 'Jane', phone: '123' },
        { propertyId: PROPERTY_ID, propertyName: 'Villa', name: 'Jane', phone: 'abc-def-ghi' },
        {
          propertyId: PROPERTY_ID,
          propertyName: 'Villa',
          name: 'Jane',
          phone: '0771234567',
          email: 'not-an-email',
        },
        {
          propertyId: PROPERTY_ID,
          propertyName: 'Villa',
          name: 'Jane',
          phone: '0771234567',
          message: 'x'.repeat(1001),
        },
        {
          propertyId: PROPERTY_ID,
          propertyName: 'Villa',
          name: 'Jane',
          phone: '0771234567',
          propertyLocation: 'y'.repeat(151),
        },
        {
          propertyId: PROPERTY_ID,
          propertyName: 'Villa',
          name: 'Jane',
          phone: '0771234567',
          preferredDate: 'z'.repeat(51),
        },
      ];

      for (const payload of badPayloads) {
        const res = await request(app).post('/api/inquiries').send(payload);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_ERROR');
      }
      expect(mockedInquiry.create).not.toHaveBeenCalled();
    });

    it('rejects invalid :id param on PATCH and DELETE with 400', async () => {
      const [patchRes, deleteRes] = await Promise.all([
        request(app)
          .patch('/api/inquiries/not-an-id/status')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ status: 'contacted' }),
        request(app)
          .delete('/api/inquiries/not-an-id')
          .set('Authorization', `Bearer ${adminToken}`),
      ]);

      expect(patchRes.status).toBe(400);
      expect(deleteRes.status).toBe(400);
      expect(mockedInquiry.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(mockedInquiry.findByIdAndDelete).not.toHaveBeenCalled();
    });

    it('rejects invalid status value on PATCH with 400', async () => {
      const res = await request(app)
        .patch(`/api/inquiries/${INQUIRY_ID}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'approved' });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
      expect(mockedInquiry.findByIdAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('Pagination clamping & NoSQL injection prevention', () => {
    it('safely defaults NaN page, clamps excessive page <= 1000, and clamps limit <= 100', async () => {
      const { skipMock, limitMock } = setupFindMock([]);
      mockedInquiry.countDocuments.mockResolvedValue(0);

      const res = await request(app)
        .get('/api/inquiries?page=abc&limit=99999')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.pagination.page).toBe(1);
      expect(res.body.data.pagination.limit).toBe(100);
      expect(skipMock).toHaveBeenCalledWith(0);
      expect(limitMock).toHaveBeenCalledWith(100);

      const highPageRes = await request(app)
        .get('/api/inquiries?page=999999&limit=10')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(highPageRes.status).toBe(200);
      expect(highPageRes.body.data.pagination.page).toBe(1000);
    });

    it('rejects NoSQL object injection in status and propertyId query params', async () => {
      const [statusInjectRes, propInjectRes] = await Promise.all([
        request(app)
          .get('/api/inquiries?status[$ne]=new')
          .set('Authorization', `Bearer ${adminToken}`),
        request(app)
          .get('/api/inquiries?propertyId[$ne]=abc')
          .set('Authorization', `Bearer ${adminToken}`),
      ]);

      expect(statusInjectRes.status).toBe(400);
      expect(propInjectRes.status).toBe(400);
      expect(mockedInquiry.find).not.toHaveBeenCalled();
    });
  });

  describe('Internal error sanitization (SEC-016)', () => {
    it('does not leak internal DB error messages in 500 responses', async () => {
      const secretError = 'MongoNetworkError: topology secret-internal-host:27017 failed';
      mockedInquiry.create.mockRejectedValue(new Error(secretError));
      mockedInquiry.find.mockImplementation(() => {
        throw new Error(secretError);
      });
      mockedInquiry.findByIdAndUpdate.mockRejectedValue(new Error(secretError));
      mockedInquiry.findByIdAndDelete.mockRejectedValue(new Error(secretError));

      const [postRes, getRes, patchRes, deleteRes] = await Promise.all([
        request(app).post('/api/inquiries').send({
          propertyId: PROPERTY_ID,
          propertyName: 'Luxury Villa in Galle',
          name: 'Jane Doe',
          phone: '+94 77 123 4567',
        }),
        request(app)
          .get('/api/inquiries')
          .set('Authorization', `Bearer ${adminToken}`),
        request(app)
          .patch(`/api/inquiries/${INQUIRY_ID}/status`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ status: 'contacted' }),
        request(app)
          .delete(`/api/inquiries/${INQUIRY_ID}`)
          .set('Authorization', `Bearer ${adminToken}`),
      ]);

      for (const res of [postRes, getRes, patchRes, deleteRes]) {
        expect(res.status).toBe(500);
        expect(res.body.success).toBe(false);
        expect(res.body.code).toBe('INTERNAL_ERROR');
        expect(res.body.error).toBeUndefined();
        expect(JSON.stringify(res.body)).not.toContain('secret-internal-host');
        expect(JSON.stringify(res.body)).not.toContain('MongoNetworkError');
      }
    });
  });
});
