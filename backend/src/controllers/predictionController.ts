import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { Prediction } from '../models/Prediction';
import { callMlPredict, getMlModelInfo, mapPredictionInterval } from '../utils/mlClient';
import { audit } from '../utils/auditLogger';
import { createError } from '../middleware/errorHandler';
import { AuthRequest } from '../middleware/auth';

function extractModelMetrics(modelInfo: Record<string, unknown> | null) {
  const raw = modelInfo?.metrics as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== 'object') return null;
  return {
    mae: typeof raw.mae === 'number' ? raw.mae : null,
    rmse: typeof raw.rmse === 'number' ? raw.rmse : null,
    r2: typeof raw.r2 === 'number' ? raw.r2 : null,
    log_r2: typeof raw.log_r2 === 'number' ? raw.log_r2 : null,
  };
}

// ── Estimate prediction via authentic ML Model (no login required) ──────────
export const estimatePrediction = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { area, bedrooms, bathrooms, location, house_age, parking } = req.body;
    const [mlResult, modelInfo] = await Promise.all([
      callMlPredict({
        area: Number(area),
        bedrooms: Number(bedrooms) || 3,
        bathrooms: Number(bathrooms) || 2,
        location: location || 'Colombo',
        house_age: Number(house_age) || 5,
        parking: Number(parking) || 1,
      }),
      getMlModelInfo(),
    ]);

    res.status(200).json({
      success: true,
      data: {
        prediction: {
          predictedPrice: mlResult.predicted_price,
          pricePerSqft: mlResult.price_per_sqft,
          modelVersion: mlResult.model_version,
          algorithm: mlResult.algorithm,
          datasetVersion: mlResult.dataset_version,
          featureImportance: mlResult.feature_importance,
          shapBreakdown: mlResult.shap_breakdown || null,
          predictionInterval: mapPredictionInterval(mlResult.prediction_interval),
          explanationMethod: mlResult.explanation_method ?? null,
          lowDataWarning: Boolean(mlResult.low_data_warning),
          districtSampleCount: mlResult.district_sample_count ?? null,
          modelMetrics: extractModelMetrics(modelInfo),
          disclaimer: mlResult.disclaimer,
        },
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── Create prediction ──────────────────────────────────────────────────────
export const createPrediction = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { area, bedrooms, bathrooms, location, house_age, parking, propertyId } =
      req.body;

    // Call the Python ML service — returns honest metrics, intervals, and low-data warnings
    const [mlResult, modelInfo] = await Promise.all([
      callMlPredict({
        area,
        bedrooms,
        bathrooms,
        location,
        house_age,
        parking,
      }),
      getMlModelInfo(),
    ]);

    const predictionInterval = mapPredictionInterval(mlResult.prediction_interval);
    const modelMetrics = extractModelMetrics(modelInfo);

    // Persist prediction to MongoDB
    const prediction = await Prediction.create({
      userId: req.user!._id,
      propertyId: propertyId || null,
      inputFeatures: { area, bedrooms, bathrooms, location, house_age, parking },
      predictedPrice: mlResult.predicted_price,
      pricePerSqft: mlResult.price_per_sqft,
      modelVersion: mlResult.model_version,
      algorithm: mlResult.algorithm,
      datasetVersion: mlResult.dataset_version,
      featureImportance: mlResult.feature_importance,
      shapBreakdown: mlResult.shap_breakdown || null,
    });

    await audit({
      userId: req.user!._id.toString(),
      action: 'PREDICTION_CREATED',
      resource: 'predictions',
      resourceId: prediction._id.toString(),
      metadata: { location, area, predictedPrice: mlResult.predicted_price },
      ipAddress: req.ip as string | undefined,
    });

    res.status(201).json({
      success: true,
      data: {
        prediction: {
          id: prediction._id,
          predictedPrice: prediction.predictedPrice,
          pricePerSqft: prediction.pricePerSqft,
          modelVersion: prediction.modelVersion,
          algorithm: prediction.algorithm,
          datasetVersion: prediction.datasetVersion,
          featureImportance: prediction.featureImportance,
          shapBreakdown: prediction.shapBreakdown || mlResult.shap_breakdown || null,
          predictionInterval,
          explanationMethod: mlResult.explanation_method ?? null,
          lowDataWarning: Boolean(mlResult.low_data_warning),
          districtSampleCount: mlResult.district_sample_count ?? null,
          modelMetrics,
          inputFeatures: prediction.inputFeatures,
          createdAt: prediction.createdAt,
          disclaimer:
            'This is an automated ML model estimate trained on Sri Lankan housing market listings. ' +
            'It is not a statutory or guaranteed market valuation.',
        },
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── Prediction history ─────────────────────────────────────────────────────
export const getPredictionHistory = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = req.user!._id;
    const rawPage = parseInt(req.query.page as string, 10);
    const rawLimit = parseInt(req.query.limit as string, 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(50, rawLimit) : 10;
    const skip = (page - 1) * limit;

    const [predictions, total] = await Promise.all([
      Prediction.find({ userId })
        .populate('propertyId', 'title location')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Prediction.countDocuments({ userId }),
    ]);

    res.json({
      success: true,
      data: {
        predictions,
        pagination: {
          total,
          page,
          limit,
          pages: Math.ceil(total / limit),
        },
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── Get single prediction ──────────────────────────────────────────────────
export const getPrediction = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id)) {
      next(createError('Invalid prediction ID.', 400, 'INVALID_ID'));
      return;
    }

    const prediction = await Prediction.findOne({
      _id: id,
      userId: req.user!._id,
    }).populate('propertyId', 'title location askingPrice');

    if (!prediction) {
      next(createError('Prediction not found.', 404, 'NOT_FOUND'));
      return;
    }

    res.json({ success: true, data: { prediction } });
  } catch (err) {
    next(err);
  }
};
