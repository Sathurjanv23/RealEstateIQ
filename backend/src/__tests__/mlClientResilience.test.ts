const mockPost = jest.fn();
const mockGet = jest.fn();

jest.mock('axios', () => {
  const actual = jest.requireActual('axios');
  return {
    ...actual,
    create: jest.fn(() => ({
      post: mockPost,
      get: mockGet,
    })),
  };
});

import {
  callMlPredict,
  checkMlHealth,
  MlServiceError,
  resolveMlTimeoutMs,
} from '../utils/mlClient';

const sampleInput = {
  area: 2000,
  bedrooms: 3,
  bathrooms: 2,
  location: 'Colombo',
  house_age: 5,
  parking: 1,
};

describe('ML Client Resilience (REIQ-065)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('resolveMlTimeoutMs', () => {
    it('defaults to 12000ms for missing/invalid/too-small values and clamps max to 60000ms', () => {
      expect(resolveMlTimeoutMs(undefined)).toBe(12000);
      expect(resolveMlTimeoutMs('abc')).toBe(12000);
      expect(resolveMlTimeoutMs('200')).toBe(12000);
      expect(resolveMlTimeoutMs('15000')).toBe(15000);
      expect(resolveMlTimeoutMs('120000')).toBe(60000);
    });
  });

  describe('callMlPredict error handling', () => {
    it('returns valid prediction payload untouched', async () => {
      mockPost.mockResolvedValueOnce({
        data: {
          predicted_price: 25000000,
          price_per_sqft: 12500,
          model_version: '2.0.0',
          algorithm: 'GradientBoostingRegressor',
          dataset_version: 'v2',
          feature_importance: { area: 0.4 },
          disclaimer: 'Estimate only.',
        },
      });

      const result = await callMlPredict(sampleInput);
      expect(result.predicted_price).toBe(25000000);
    });

    it('rejects malformed or non-positive predicted_price with 502 ML_INVALID_RESPONSE', async () => {
      mockPost.mockResolvedValueOnce({ data: { predicted_price: NaN } });
      await expect(callMlPredict(sampleInput)).rejects.toMatchObject({
        name: 'MlServiceError',
        statusCode: 502,
        code: 'ML_INVALID_RESPONSE',
      });

      mockPost.mockResolvedValueOnce({ data: { predicted_price: -100 } });
      await expect(callMlPredict(sampleInput)).rejects.toBeInstanceOf(MlServiceError);
    });

    it('maps timeout errors to 504 ML_TIMEOUT', async () => {
      mockPost.mockRejectedValueOnce({ code: 'ECONNABORTED', message: 'timeout of 12000ms exceeded' });
      await expect(callMlPredict(sampleInput)).rejects.toMatchObject({
        statusCode: 504,
        code: 'ML_TIMEOUT',
      });
    });

    it('maps unreachable ML service to 503 ML_UNAVAILABLE', async () => {
      mockPost.mockRejectedValueOnce({ request: {}, message: 'ECONNREFUSED' });
      await expect(callMlPredict(sampleInput)).rejects.toMatchObject({
        statusCode: 503,
        code: 'ML_UNAVAILABLE',
      });
    });

    it('maps upstream 503 to 503 ML_UNAVAILABLE and 422 to 400 ML_VALIDATION_ERROR', async () => {
      mockPost.mockRejectedValueOnce({ response: { status: 503, data: { detail: 'not loaded' } } });
      await expect(callMlPredict(sampleInput)).rejects.toMatchObject({
        statusCode: 503,
        code: 'ML_UNAVAILABLE',
      });

      mockPost.mockRejectedValueOnce({
        response: { status: 422, data: { detail: 'Invalid location' } },
      });
      await expect(callMlPredict(sampleInput)).rejects.toMatchObject({
        statusCode: 400,
        code: 'ML_VALIDATION_ERROR',
      });
    });
  });

  describe('checkMlHealth', () => {
    it('returns true only when /ready returns 200 and model_loaded is strictly true', async () => {
      mockGet.mockResolvedValueOnce({ status: 200, data: { model_loaded: true } });
      await expect(checkMlHealth()).resolves.toBe(true);
      expect(mockGet).toHaveBeenCalledWith('/ready', { timeout: 5000 });

      mockGet.mockResolvedValueOnce({ status: 200, data: { model_loaded: false } });
      await expect(checkMlHealth()).resolves.toBe(false);

      mockGet.mockResolvedValueOnce({ status: 503, data: { model_loaded: true } });
      await expect(checkMlHealth()).resolves.toBe(false);

      mockGet.mockRejectedValueOnce(new Error('network error'));
      await expect(checkMlHealth()).resolves.toBe(false);
    });
  });
});
