"""
RealEstateIQ ML Service — FastAPI Application Entry Point
"""

import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes import router
from app.prediction.predictor import ModelNotFoundError, Predictor

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Pre-load the model at startup."""
    try:
        predictor = Predictor.get_instance()
        logger.info(
            "Model loaded: %s (%s)", predictor.model_version, predictor.algorithm
        )
        print(
            f"[OK] Model loaded: {predictor.model_version} ({predictor.algorithm})"
        )
    except ModelNotFoundError as e:
        logger.warning("%s", e)
        print(f"[WARNING] {e}")
        print("   The /predict endpoint will return 503 until the model is trained.")
    yield


app = FastAPI(
    title="RealEstateIQ ML Service",
    description=(
        "AI-powered property price prediction API. "
        "Trained on authentic Sri Lanka real estate market transactions."
    ),
    version="2.0.0",
    lifespan=lifespan,
)

# CORS — allow requests from the Node.js backend
allowed_origins = [
    origin.strip()
    for origin in os.getenv(
        "ALLOWED_ORIGINS", "http://localhost:5000,http://backend:5000"
    ).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "Authorization"],
)

app.include_router(router, prefix="")

if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", 8000))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=False)
