import mongoose from 'mongoose';
import request from 'supertest';
import app from '../app';
import { connectDB } from '../config/database';
import { Inquiry } from '../models/Inquiry';
import { Property } from '../models/Property';
import { User } from '../models/User';

describe('Inquiry Endpoints', () => {
  let adminToken = '';
  let userToken = '';
  let testInquiryId = '';
  const testUserEmail = `inquiry-rbac-user-${Date.now()}@example.com`;
  const testUserPassword = 'User@123456';

  beforeAll(async () => {
    await connectDB();
    const adminLoginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@realestate-iq.com', password: 'Admin@123456' });
    adminToken = adminLoginRes.body.data.token;

    await request(app)
      .post('/api/auth/register')
      .send({ name: 'Regular User', email: testUserEmail, password: testUserPassword });
    const userLoginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: testUserEmail, password: testUserPassword });
    userToken = userLoginRes.body.data?.token || '';
  });

  afterAll(async () => {
    if (testInquiryId) {
      await Inquiry.findByIdAndDelete(testInquiryId);
    }
    await User.deleteOne({ email: testUserEmail });
    await mongoose.connection.close();
  });

  it('POST /api/inquiries should submit a viewing inquiry for an existing property and reject unknown IDs', async () => {
    const missingRes = await request(app)
      .post('/api/inquiries')
      .send({
        propertyId: new mongoose.Types.ObjectId().toString(),
        propertyName: 'Nonexistent Property',
        propertyLocation: 'Colombo',
        name: 'John Doe',
        phone: '+94 77 123 4567',
      });
    expect(missingRes.status).toBe(404);
    expect(missingRes.body.code).toBe('NOT_FOUND');

    const existingProperty = await Property.findOne({ status: { $ne: 'rejected' } }).lean();
    expect(existingProperty).toBeTruthy();

    const res = await request(app)
      .post('/api/inquiries')
      .send({
        propertyId: existingProperty!._id.toString(),
        propertyName: 'Luxury Penthouse in Colombo',
        propertyLocation: 'Colombo',
        name: 'John Doe',
        phone: '+94 77 123 4567',
        email: 'johndoe@example.com',
        preferredDate: '2026-10-01',
        message: 'Interested in a weekend morning viewing.',
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.inquiry).toBeDefined();
    expect(res.body.data.inquiry.propertyOwnerId).toBeUndefined();
    expect(res.body.data.inquiry.name).toBe('John Doe');
    expect(res.body.data.inquiry.status).toBe('new');
    testInquiryId = res.body.data.inquiry._id;
  });

  it('unauthenticated GET / PATCH / DELETE should return 401', async () => {
    const [getRes, patchRes, deleteRes] = await Promise.all([
      request(app).get('/api/inquiries'),
      request(app).patch(`/api/inquiries/${testInquiryId}/status`).send({ status: 'contacted' }),
      request(app).delete(`/api/inquiries/${testInquiryId}`),
    ]);

    expect(getRes.status).toBe(401);
    expect(patchRes.status).toBe(401);
    expect(deleteRes.status).toBe(401);
  });

  it('non-admin USER GET / PATCH / DELETE should return 403', async () => {
    expect(userToken).toBeTruthy();
    const [getRes, patchRes, deleteRes] = await Promise.all([
      request(app).get('/api/inquiries').set('Authorization', `Bearer ${userToken}`),
      request(app)
        .patch(`/api/inquiries/${testInquiryId}/status`)
        .set('Authorization', `Bearer ${userToken}`)
        .send({ status: 'contacted' }),
      request(app)
        .delete(`/api/inquiries/${testInquiryId}`)
        .set('Authorization', `Bearer ${userToken}`),
    ]);

    expect(getRes.status).toBe(403);
    expect(patchRes.status).toBe(403);
    expect(deleteRes.status).toBe(403);
  });

  it('GET /api/inquiries should return inquiry list with admin auth', async () => {
    const res = await request(app)
      .get('/api/inquiries')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data.inquiries)).toBe(true);
    expect(res.body.data.inquiries.length).toBeGreaterThan(0);
  });

  it('PATCH /api/inquiries/:id/status should update inquiry status', async () => {
    const res = await request(app)
      .patch(`/api/inquiries/${testInquiryId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'contacted' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.inquiry.status).toBe('contacted');
  });

  it('DELETE /api/inquiries/:id should delete an inquiry', async () => {
    const res = await request(app)
      .delete(`/api/inquiries/${testInquiryId}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    testInquiryId = ''; // already deleted
  });
});
