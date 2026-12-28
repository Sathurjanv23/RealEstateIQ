"""
FastAPI routes for the RealEstateIQ ML service.
"""

import logging

from fastapi import APIRouter, HTTPException

from app.prediction.predictor import ModelNotFoundError, Predictor
from app.schemas.prediction import (
    HealthResponse,
    ModelInfoResponse,
    PredictRequest,
    PredictResponse,
)

logger = logging.getLogger(__name__)
router = APIRouter()


def get_predictor() -> Predictor:
    """Get predictor singleton, raising 503 if model is not loaded."""
    try:
        return Predictor.get_instance()
    except ModelNotFoundError:
        logger.error("Model artifacts not available when handling request.")
        raise HTTPException(
            status_code=503,
            detail="ML model is currently unavailable. Please train or deploy the model first.",
        )


@router.get("/health", response_model=HealthResponse, tags=["Health"])
async def health_check():
    """Health check endpoint."""
    try:
        predictor = Predictor.get_instance()
        return HealthResponse(
            status="ok",
            model_version=predictor.model_version,
            algorithm=predictor.algorithm,
            model_loaded=True,
        )
    except ModelNotFoundError:
        return HealthResponse(
            status="model_not_loaded",
            model_version="none",
            algorithm="none",
            model_loaded=False,
        )


@router.get("/ready", response_model=HealthResponse, tags=["Health"])
async def readiness_check():
    """Readiness probe: returns 200 only when the ML model is loaded, otherwise 503."""
    predictor = get_predictor()
    return HealthResponse(
        status="ok",
        model_version=predictor.model_version,
        algorithm=predictor.algorithm,
        model_loaded=True,
    )


@router.get("/model-info", response_model=ModelInfoResponse, tags=["Model"])
async def model_info():
    """Returns detailed model metadata including honest evaluation metrics."""
    predictor = get_predictor()
    return ModelInfoResponse(**predictor.get_model_info())


@router.post("/predict", response_model=PredictResponse, tags=["Prediction"])
async def predict(request: PredictRequest):
    """
    Predict property price using the trained ML model.

    Input features are validated, preprocessed using the saved pipeline,
    and passed to the trained model. Returns the estimated price in LKR.

    Note: Output is an ML estimate, not a guaranteed market valuation.
    """
    predictor = get_predictor()

    try:
        result = predictor.predict(
            area=request.area,
            bedrooms=request.bedrooms,
            bathrooms=request.bathrooms,
            location=request.location,
            house_age=request.house_age,
            parking=request.parking,
        )
    except Exception:
        logger.exception("Prediction failed for location=%s", request.location)
        raise HTTPException(
            status_code=500,
            detail="Prediction failed due to an internal error.",
        )

    return PredictResponse(**result)
