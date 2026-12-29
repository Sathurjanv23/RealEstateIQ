import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';

const TEST_JWT_SECRET = 'test-jwt-secret-validation-security';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

jest.mock('../utils/auditLogger', () => ({
  audit: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../utils/mlClient', () => ({
  getMlModelInfo: jest.fn().mockResolvedValue(null),
  predictWithMl: jest.fn(),
  checkMlHealth: jest.fn(),
}));

import app from '../app';
import { User } from '../models/User';
import { Property } from '../models/Property';
import { Offer } from '../models/Offer';
import { RentalApplication } from '../models/RentalApplication';
import { MlModel } from '../models/MlModel';

const buyerId = new mongoose.Types.ObjectId('65f000000000000000000001');
const sellerId = new mongoose.Types.ObjectId('65f000000000000000000002');
const adminId = new mongoose.Types.ObjectId('65f000000000000000000003');
const otherId = new mongoose.Types.ObjectId('65f000000000000000000004');
const propertyId = new mongoose.Types.ObjectId('65f000000000000000000010');
const offerId = new mongoose.Types.ObjectId('65f000000000000000000020');
const rentalId = new mongoose.Types.ObjectId('65f000000000000000000030');

const usersById: Record<string, { _id: mongoose.Types.ObjectId; role: string; name: string; email: string }> = {
  [buyerId.toString()]: { _id: buyerId, role: 'USER', name: 'Buyer User', email: 'buyer@example.com' },
  [sellerId.toString()]: { _id: sellerId, role: 'USER', name: 'Seller User', email: 'seller@example.com' },
  [adminId.toString()]: { _id: adminId, role: 'ADMIN', name: 'Admin User', email: 'admin@example.com' },
  [otherId.toString()]: { _id: otherId, role: 'USER', name: 'Other User', email: 'other@example.com' },
};

const makeToken = (userId: mongoose.Types.ObjectId): string =>
  jwt.sign({ userId: userId.toString() }, TEST_JWT_SECRET, { expiresIn: '1h' });

const createChainableQuery = <T>(result: T) => {
  const query: any = {
    select: jest.fn().mockReturnThis(),
    populate: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(result),
    then: (resolve: (val: T) => unknown, reject: (err: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return query;
};

describe('Validation & Security Hardening (SEC-013..SEC-015)', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(User, 'findById').mockImplementation((id: any) => {
      const found = usersById[String(id)] ?? null;
      return {
        select: jest.fn().mockResolvedValue(found),
      } as any;
    });
  });

  describe('Property Controller (SEC-013)', () => {
    it('escapes regex injection / ReDoS payloads and ignores object query params in getProperties', async () => {
      const findMock = jest
        .spyOn(Property, 'find')
        .mockImplementation(() => createChainableQuery([]));
      jest.spyOn(Property, 'countDocuments').mockResolvedValue(0 as any);

      // Malformed regex bracket payload in search & location + long search string
      const longSearch = `${'(a+)+$'.repeat(30)}[invalid`;
      const res1 = await request(app).get('/api/properties').query({
        search: longSearch,
        location: '[unclosed(group',
        district: 'Colombo.+*?',
        page: 'not-a-number',
        limit: '-5',
        minPrice: '-100',
        maxPrice: 'abc',
      });

      expect(res1.status).toBe(200);
      expect(res1.body.data.pagination.page).toBe(1);
      expect(res1.body.data.pagination.limit).toBe(12);

      const passedFilter = (findMock.mock.calls as any[][])[0][0];
      expect(passedFilter.askingPrice).toBeUndefined();
      expect(Array.isArray(passedFilter.$and)).toBe(true);

      const searchClause = passedFilter.$and.find((c: any) =>
        Array.isArray(c.$or) && c.$or.some((o: any) => o.title)
      );
      expect(searchClause).toBeDefined();
      const escapedSearchRegex = searchClause.$or[0].title.$regex as string;
      // Should be safe to compile as RegExp and capped from <= 100 original chars
      expect(() => new RegExp(escapedSearchRegex, 'i')).not.toThrow();
      expect(escapedSearchRegex).toContain('\\(a\\+\\)\\+\\$');
      // Verify the raw 100-char slice didn't include the trailing `[invalid`
      expect(escapedSearchRegex).not.toContain('\\[invalid');

      const locationClause = passedFilter.$and.find((c: any) =>
        Array.isArray(c.$or) && c.$or.some((o: any) => o.location && !o.title)
      );
      expect(locationClause.$or[0].location.$regex).toBeInstanceOf(RegExp);
      expect(locationClause.$or[0].location.$regex.source).toBe('^\\[unclosed\\(group$');

      const districtClause = passedFilter.$and.find((c: any) => c.district);
      expect(districtClause.district.$regex.source).toBe('^Colombo\\.\\+\\*\\?$');

      // Non-string NoSQL injection objects must be ignored
      findMock.mockClear();
      const res2 = await request(app).get('/api/properties?location[$ne]=&propertyType[$ne]=&status[$ne]=active&search[$regex]=.*&listingType[$ne]=sale');
      expect(res2.status).toBe(200);
      const passedFilter2 = (findMock.mock.calls as any[][])[0][0];
      expect(passedFilter2.$and).toBeUndefined();
      expect(passedFilter2.propertyType).toBeUndefined();
      expect(passedFilter2.listingType).toBeUndefined();
      expect(passedFilter2.status).toEqual({ $ne: 'rejected' });
    });

    it('strips owner email and phone from getProperties and getProperty', async () => {
      const listQuery = createChainableQuery([
        { _id: propertyId, title: 'Villa', createdBy: { _id: sellerId, name: 'Seller User' } },
      ]);
      jest.spyOn(Property, 'find').mockReturnValue(listQuery as any);
      jest.spyOn(Property, 'countDocuments').mockResolvedValue(1 as any);

      const listRes = await request(app).get('/api/properties');
      expect(listRes.status).toBe(200);
      expect(listQuery.populate).toHaveBeenCalledWith('createdBy', 'name');
      expect(listRes.body.data.properties[0].createdBy.email).toBeUndefined();

      const singleQuery = createChainableQuery({
        _id: propertyId,
        title: 'Villa',
        createdBy: { _id: sellerId, name: 'Seller User' },
      });
      jest.spyOn(Property, 'findOne').mockReturnValue(singleQuery as any);

      const singleRes = await request(app).get(`/api/properties/${propertyId.toString()}`);
      expect(singleRes.status).toBe(200);
      expect(singleQuery.populate).toHaveBeenCalledWith('createdBy', 'name');
      expect(singleRes.body.data.property.createdBy.email).toBeUndefined();
      expect(singleRes.body.data.property.createdBy.phone).toBeUndefined();
    });

    it('returns 400 on invalid MongoId params', async () => {
      const token = makeToken(sellerId);

      const getRes = await request(app).get('/api/properties/not-an-id');
      expect(getRes.status).toBe(400);
      expect(getRes.body.code).toBe('INVALID_ID');

      const putRes = await request(app)
        .put('/api/properties/not-an-id')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'Valid Updated Title' });
      expect(putRes.status).toBe(400);
      expect(putRes.body.code).toBe('INVALID_ID');

      const delRes = await request(app)
        .delete('/api/properties/not-an-id')
        .set('Authorization', `Bearer ${token}`);
      expect(delRes.status).toBe(400);
      expect(delRes.body.code).toBe('INVALID_ID');

      const saveRes = await request(app)
        .post('/api/properties/not-an-id/save')
        .set('Authorization', `Bearer ${token}`);
      expect(saveRes.status).toBe(400);
      expect(saveRes.body.code).toBe('INVALID_ID');

      const unsaveRes = await request(app)
        .delete('/api/properties/not-an-id/save')
        .set('Authorization', `Bearer ${token}`);
      expect(unsaveRes.status).toBe(400);
      expect(unsaveRes.body.code).toBe('INVALID_ID');

      const compareRes = await request(app)
        .post('/api/properties/compare')
        .set('Authorization', `Bearer ${token}`)
        .send({ ids: ['bad-1', 'bad-2'] });
      expect(compareRes.status).toBe(400);
      expect(compareRes.body.code).toBe('INVALID_ID');
    });

    it('blocks mass assignment on createProperty and updateProperty', async () => {
      const createMock = jest.spyOn(Property, 'create').mockImplementation(async (doc: any) => ({
        _id: propertyId,
        ...doc,
      }));

      const createRes = await request(app)
        .post('/api/properties')
        .set('Authorization', `Bearer ${makeToken(sellerId)}`)
        .send({
          title: 'Modern Colombo Home',
          propertyType: 'house',
          location: 'Colombo',
          area: 2000,
          bedrooms: 3,
          bathrooms: 2,
          houseAge: 5,
          askingPrice: 45000000,
          featured: true,
          featuredExpiresAt: '2099-01-01T00:00:00.000Z',
          createdBy: otherId.toString(),
          status: 'sold',
          _id: otherId.toString(),
        });

      expect(createRes.status).toBe(201);
      const createdPayload = createMock.mock.calls[0][0] as any;
      expect(createdPayload.featured).toBeUndefined();
      expect(createdPayload.featuredExpiresAt).toBeUndefined();
      expect(createdPayload._id).toBeUndefined();
      expect(createdPayload.status).toBe('active');
      expect(createdPayload.createdBy.toString()).toBe(sellerId.toString());

      // Non-admin update strips featured, createdBy, status, _id
      jest.spyOn(Property, 'findById').mockResolvedValue({
        _id: propertyId,
        createdBy: sellerId,
      } as any);
      const updateMock = jest
        .spyOn(Property, 'findByIdAndUpdate')
        .mockResolvedValue({ _id: propertyId, title: 'Updated Home' } as any);

      const updateRes = await request(app)
        .put(`/api/properties/${propertyId.toString()}`)
        .set('Authorization', `Bearer ${makeToken(sellerId)}`)
        .send({
          title: 'Updated Home',
          featured: true,
          featuredExpiresAt: '2099-01-01T00:00:00.000Z',
          createdBy: otherId.toString(),
          status: 'sold',
          _id: otherId.toString(),
        });

      expect(updateRes.status).toBe(200);
      const updatePayload = updateMock.mock.calls[0][1] as any;
      expect(updatePayload.title).toBe('Updated Home');
      expect(updatePayload.featured).toBeUndefined();
      expect(updatePayload.featuredExpiresAt).toBeUndefined();
      expect(updatePayload.createdBy).toBeUndefined();
      expect(updatePayload.status).toBeUndefined();
      expect(updatePayload._id).toBeUndefined();

      // Admin may update status, but still not featured/createdBy
      updateMock.mockClear();
      const adminUpdateRes = await request(app)
        .put(`/api/properties/${propertyId.toString()}`)
        .set('Authorization', `Bearer ${makeToken(adminId)}`)
        .send({ status: 'rejected', featured: true, createdBy: otherId.toString() });

      expect(adminUpdateRes.status).toBe(200);
      const adminPayload = updateMock.mock.calls[0][1] as any;
      expect(adminPayload.status).toBe('rejected');
      expect(adminPayload.featured).toBeUndefined();
      expect(adminPayload.createdBy).toBeUndefined();
    });
  });

  describe('Offer Routes & Controller (SEC-014)', () => {
    it('rejects negative offer amount, invalid email, and self-offer', async () => {
      const buyerToken = makeToken(buyerId);

      const negRes = await request(app)
        .post('/api/offers')
        .set('Authorization', `Bearer ${buyerToken}`)
        .send({
          propertyId: propertyId.toString(),
          offerAmount: -5000,
          buyerName: 'John Buyer',
          buyerEmail: 'buyer@example.com',
          buyerPhone: '0771234567',
        });
      expect(negRes.status).toBe(400);
      expect(negRes.body.code).toBe('VALIDATION_ERROR');

      const emailRes = await request(app)
        .post('/api/offers')
        .set('Authorization', `Bearer ${buyerToken}`)
        .send({
          propertyId: propertyId.toString(),
          offerAmount: 30000000,
          buyerName: 'John Buyer',
          buyerEmail: 'not-an-email',
          buyerPhone: '0771234567',
        });
      expect(emailRes.status).toBe(400);
      expect(emailRes.body.code).toBe('VALIDATION_ERROR');

      jest.spyOn(Property, 'findById').mockResolvedValue({
        _id: propertyId,
        createdBy: buyerId,
        askingPrice: 35000000,
      } as any);

      const selfRes = await request(app)
        .post('/api/offers')
        .set('Authorization', `Bearer ${buyerToken}`)
        .send({
          propertyId: propertyId.toString(),
          offerAmount: 30000000,
          buyerName: 'John Buyer',
          buyerEmail: 'buyer@example.com',
          buyerPhone: '0771234567',
        });
      expect(selfRes.status).toBe(400);
      expect(selfRes.body.code).toBe('SELF_OFFER_NOT_ALLOWED');
    });

    it('enforces offer status transition state machine and role permissions', async () => {
      const sellerToken = makeToken(sellerId);
      const buyerToken = makeToken(buyerId);

      // Reject ACCEPTED -> REJECTED with 409
      const acceptedOffer = {
        _id: offerId,
        sellerId,
        buyerId,
        status: 'ACCEPTED',
        save: jest.fn().mockResolvedValue(undefined),
      };
      jest.spyOn(Offer, 'findById').mockResolvedValue(acceptedOffer as any);

      const invalidRes = await request(app)
        .patch(`/api/offers/${offerId.toString()}/status`)
        .set('Authorization', `Bearer ${sellerToken}`)
        .send({ status: 'REJECTED' });
      expect(invalidRes.status).toBe(409);
      expect(invalidRes.body.code).toBe('INVALID_STATE_TRANSITION');
      expect(acceptedOffer.save).not.toHaveBeenCalled();

      // Allow buyer WITHDRAWN on PENDING via atomic findOneAndUpdate
      const pendingOffer = {
        _id: offerId,
        sellerId,
        buyerId,
        status: 'PENDING',
      };
      jest.spyOn(Offer, 'findById').mockResolvedValue(pendingOffer as any);
      const offerUpdateSpy = jest.spyOn(Offer, 'findOneAndUpdate').mockResolvedValue({
        ...pendingOffer,
        status: 'WITHDRAWN',
      } as any);

      const withdrawRes = await request(app)
        .patch(`/api/offers/${offerId.toString()}/status`)
        .set('Authorization', `Bearer ${buyerToken}`)
        .send({ status: 'WITHDRAWN', counterOfferAmount: 1, counterMessage: 'tamper' });
      expect(withdrawRes.status).toBe(200);
      expect(offerUpdateSpy).toHaveBeenCalledWith(
        { _id: offerId.toString(), status: 'PENDING' },
        { $set: { status: 'WITHDRAWN' } },
        { new: true, runValidators: true }
      );

      // Reject seller WITHDRAWN on PENDING with 403
      const pendingOffer2 = {
        _id: offerId,
        sellerId,
        buyerId,
        status: 'PENDING',
        save: jest.fn().mockResolvedValue(undefined),
      };
      jest.spyOn(Offer, 'findById').mockResolvedValue(pendingOffer2 as any);

      const sellerWithdrawRes = await request(app)
        .patch(`/api/offers/${offerId.toString()}/status`)
        .set('Authorization', `Bearer ${sellerToken}`)
        .send({ status: 'WITHDRAWN' });
      expect(sellerWithdrawRes.status).toBe(403);
      expect(pendingOffer2.save).not.toHaveBeenCalled();
    });
  });

  describe('Rental Routes & Controller (SEC-014)', () => {
    it('rejects missing or false identityVerificationConsent with 400', async () => {
      const tenantToken = makeToken(buyerId);
      const baseBody = {
        propertyId: propertyId.toString(),
        fullName: 'Jane Tenant',
        email: 'tenant@example.com',
        phone: '0779876543',
        monthlyIncome: 250000,
        moveInDate: '2027-01-15',
      };

      const missingRes = await request(app)
        .post('/api/rentals/apply')
        .set('Authorization', `Bearer ${tenantToken}`)
        .send(baseBody);
      expect(missingRes.status).toBe(400);
      expect(missingRes.body.code).toBe('VALIDATION_ERROR');

      const falseRes = await request(app)
        .post('/api/rentals/apply')
        .set('Authorization', `Bearer ${tenantToken}`)
        .send({ ...baseBody, identityVerificationConsent: false });
      expect(falseRes.status).toBe(400);
      expect(falseRes.body.code).toBe('VALIDATION_ERROR');

      jest.spyOn(Property, 'findById').mockResolvedValue({
        _id: propertyId,
        createdBy: sellerId,
      } as any);
      jest.spyOn(RentalApplication, 'create').mockImplementation(async (doc: any) => ({
        _id: rentalId,
        ...doc,
      }));

      const okRes = await request(app)
        .post('/api/rentals/apply')
        .set('Authorization', `Bearer ${tenantToken}`)
        .send({ ...baseBody, identityVerificationConsent: true });
      expect(okRes.status).toBe(201);
    });

    it('enforces rental application state machine', async () => {
      const landlordToken = makeToken(sellerId);
      const tenantToken = makeToken(buyerId);

      // Reject DECLINED -> APPROVED with 409
      const declinedApp = {
        _id: rentalId,
        landlordId: sellerId,
        tenantId: buyerId,
        status: 'DECLINED',
        save: jest.fn().mockResolvedValue(undefined),
      };
      jest.spyOn(RentalApplication, 'findById').mockResolvedValue(declinedApp as any);

      const invalidRes = await request(app)
        .patch(`/api/rentals/${rentalId.toString()}/status`)
        .set('Authorization', `Bearer ${landlordToken}`)
        .send({ status: 'APPROVED' });
      expect(invalidRes.status).toBe(409);
      expect(invalidRes.body.code).toBe('INVALID_STATE_TRANSITION');
      expect(declinedApp.save).not.toHaveBeenCalled();

      // Allow tenant WITHDRAWN on PENDING via atomic findOneAndUpdate
      const pendingApp = {
        _id: rentalId,
        landlordId: sellerId,
        tenantId: buyerId,
        status: 'PENDING',
      };
      jest.spyOn(RentalApplication, 'findById').mockResolvedValue(pendingApp as any);
      const rentalUpdateSpy = jest.spyOn(RentalApplication, 'findOneAndUpdate').mockResolvedValue({
        ...pendingApp,
        status: 'WITHDRAWN',
      } as any);

      const withdrawRes = await request(app)
        .patch(`/api/rentals/${rentalId.toString()}/status`)
        .set('Authorization', `Bearer ${tenantToken}`)
        .send({ status: 'WITHDRAWN' });
      expect(withdrawRes.status).toBe(200);
      expect(rentalUpdateSpy).toHaveBeenCalledWith(
        { _id: rentalId.toString(), status: 'PENDING' },
        { $set: { status: 'WITHDRAWN' } },
        { new: true, runValidators: true }
      );
    });
  });

  describe('Market Controller (SEC-015)', () => {
    it('ignores non-string object query params and uses realistic LKR bucket boundaries', async () => {
      const aggregateMock = jest.spyOn(Property, 'aggregate').mockResolvedValue([] as any);
      jest.spyOn(Property, 'find').mockReturnValue(createChainableQuery([]) as any);

      const res = await request(app).get(
        '/api/market/analytics?location[$ne]=Colombo&propertyType[$ne]=house'
      );

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      const firstPipeline = aggregateMock.mock.calls[0][0] as any[];
      expect(firstPipeline[0]).toEqual({ $match: {} });

      // 4th aggregate call is priceDistribution
      const bucketPipeline = aggregateMock.mock.calls[3][0] as any[];
      const bucketStage = bucketPipeline.find((stage) => stage.$bucket);
      expect(bucketStage.$bucket.boundaries).toEqual([
        0, 10000000, 25000000, 50000000, 75000000, 100000000, 200000000,
      ]);
      expect(bucketStage.$bucket.default).toBe('200000000+');
    });

    it('returns 503 MODEL_INFO_UNAVAILABLE when neither ML service nor DB has a model', async () => {
      jest.spyOn(MlModel, 'findOne').mockReturnValue({
        sort: jest.fn().mockResolvedValue(null),
      } as any);

      const res = await request(app).get('/api/market/model-info');
      expect(res.status).toBe(503);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe('MODEL_INFO_UNAVAILABLE');
    });

    it('sanitizes non-string and non-finite query params in getRecommendations', async () => {
      const findMock = jest
        .spyOn(Property, 'find')
        .mockReturnValue(createChainableQuery([]) as any);

      const res = await request(app)
        .get(
          '/api/market/recommendations?location[$ne]=&propertyType[$ne]=&budget=NaN&bedrooms=-1&bathrooms=Infinity&minArea=abc'
        )
        .set('Authorization', `Bearer ${makeToken(buyerId)}`);

      expect(res.status).toBe(200);
      expect(findMock).toHaveBeenCalledWith({});
      expect(res.body.data.matchingCriteria).toEqual({
        budget: null,
        location: null,
        bedrooms: null,
        bathrooms: null,
        minArea: null,
        maxArea: null,
        propertyType: null,
      });
    });
  });
});
