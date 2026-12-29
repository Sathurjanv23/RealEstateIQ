import axios, { AxiosError } from 'axios';
import { logger } from './logger';

const ML_SERVICE_URL = process.env.ML_SERVICE_URL || 'http://localhost:8000';
const DEFAULT_ML_TIMEOUT_MS = 12000;

export function resolveMlTimeoutMs(raw?: string): number {
  const parsed = Number.parseInt(raw || '', 10);
  if (!Number.isFinite(parsed) || parsed < 1000) return DEFAULT_ML_TIMEOUT_MS;
  return Math.min(parsed, 60000);
}

const mlClient = axios.create({
  baseURL: ML_SERVICE_URL,
  timeout: resolveMlTimeoutMs(process.env.ML_SERVICE_TIMEOUT_MS),
  headers: { 'Content-Type': 'application/json' },
});

export class MlServiceError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 503, code = 'ML_UNAVAILABLE') {
    super(message);
    this.name = 'MlServiceError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface MlPredictInput {
  area: number;
  bedrooms: number;
  bathrooms: number;
  location: string;
  house_age: number;
  parking: number;
}

export interface WaterfallFactor {
  id: string;
  feature: string;
  user_value: string;
  impact_lkr: number;
  shap_value: number;
  impact_percentage: number;
  direction: 'positive' | 'negative';
  explanation: string;
}

export interface ShapBreakdown {
  base_value_lkr: number;
  final_predicted_price_lkr: number;
  net_impact_lkr: number;
  factors: WaterfallFactor[];
  summary: string;
}

export interface MlPredictionInterval {
  low: number;
  high: number;
  level: number;
  method: string;
  empirical_coverage?: number | null;
}

export interface MlPredictResponse {
  predicted_price: number;
  price_per_sqft: number | null;
  model_version: string;
  algorithm: string;
  dataset_version: string;
  feature_importance: Record<string, number>;
  shap_breakdown?: ShapBreakdown | null;
  prediction_interval?: MlPredictionInterval | null;
  explanation_method?: string | null;
  low_data_warning?: boolean;
  district_sample_count?: number | null;
  disclaimer: string;
}

export function mapPredictionInterval(interval?: MlPredictionInterval | null) {
  if (!interval) return null;
  return {
    low: interval.low,
    high: interval.high,
    level: interval.level,
    method: interval.method,
    empiricalCoverage: interval.empirical_coverage ?? null,
  };
}

/**
 * Calls the Python ML service to get a price prediction.
 * Throws a typed MlServiceError if the service is unavailable, times out,
 * or returns an invalid payload. Never fabricates fallback predictions.
 */
export async function callMlPredict(input: MlPredictInput): Promise<MlPredictResponse> {
  try {
    const response = await mlClient.post<MlPredictResponse>('/predict', input);
    const data = response.data;
    if (
      !data ||
      typeof data !== 'object' ||
      typeof data.predicted_price !== 'number' ||
      !Number.isFinite(data.predicted_price) ||
      data.predicted_price <= 0
    ) {
      logger.error('ML service returned an invalid prediction payload.');
      throw new MlServiceError(
        'ML prediction service returned an invalid response. Please try again later.',
        502,
        'ML_INVALID_RESPONSE'
      );
    }
    return data;
  } catch (error) {
    if (error instanceof MlServiceError) {
      throw error;
    }
    const axiosErr = error as AxiosError<{ detail?: string }>;
    if (axiosErr.code === 'ECONNABORTED' || axiosErr.code === 'ETIMEDOUT') {
      logger.error(`ML service request timed out: ${axiosErr.message}`);
      throw new MlServiceError(
        'ML prediction service timed out. Please try again later.',
        504,
        'ML_TIMEOUT'
      );
    }
    if (axiosErr.response) {
      const status = axiosErr.response.status;
      logger.error(`ML service returned ${status}`);
      if (status === 422 || status === 400) {
        const detail =
          typeof axiosErr.response.data?.detail === 'string'
            ? axiosErr.response.data.detail
            : 'Invalid prediction input.';
        throw new MlServiceError(detail, 400, 'ML_VALIDATION_ERROR');
      }
      if (status === 503) {
        throw new MlServiceError(
          'ML prediction model is currently unavailable. Please try again later.',
          503,
          'ML_UNAVAILABLE'
        );
      }
      throw new MlServiceError(
        'ML prediction service encountered an error. Please try again later.',
        502,
        'ML_UPSTREAM_ERROR'
      );
    } else if (axiosErr.request) {
      logger.error('ML service unreachable:', axiosErr.message);
      throw new MlServiceError(
        'ML prediction service is currently unavailable. Please try again later.',
        503,
        'ML_UNAVAILABLE'
      );
    }
    throw new MlServiceError(
      'ML prediction service is currently unavailable. Please try again later.',
      503,
      'ML_UNAVAILABLE'
    );
  }
}

export async function checkMlHealth(): Promise<boolean> {
  try {
    const resp = await mlClient.get('/ready', { timeout: 5000 });
    return resp.status === 200 && resp.data?.model_loaded === true;
  } catch {
    return false;
  }
}

export async function getMlModelInfo(): Promise<Record<string, unknown> | null> {
  try {
    const resp = await mlClient.get('/model-info', { timeout: 5000 });
    return resp.data;
  } catch {
    return null;
  }
}
