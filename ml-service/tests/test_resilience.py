"""Resilience and readiness probe tests for the RealEstateIQ ML service."""

from unittest.mock import patch

from fastapi.testclient import TestClient

from main import app
from app.prediction.predictor import ModelNotFoundError

client = TestClient(app)


def test_ready_returns_503_when_model_unavailable():
    with patch("app.api.routes.Predictor.get_instance", side_effect=ModelNotFoundError("missing")):
        response = client.get("/ready")
    assert response.status_code == 503
    assert "unavailable" in response.json()["detail"].lower()


def test_health_reports_model_not_loaded_when_unavailable():
    with patch("app.api.routes.Predictor.get_instance", side_effect=ModelNotFoundError("missing")):
        response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["model_loaded"] is False
    assert body["status"] == "model_not_loaded"


def test_predict_returns_503_when_model_unavailable_without_fake_values():
    with patch("app.api.routes.Predictor.get_instance", side_effect=ModelNotFoundError("missing")):
        response = client.post(
            "/predict",
            json={
                "area": 2000,
                "bedrooms": 3,
                "bathrooms": 2,
                "location": "Colombo",
                "house_age": 5,
                "parking": 1,
            },
        )
    assert response.status_code == 503
    assert "predicted_price" not in response.json()


def test_ready_returns_200_when_model_loaded():
    response = client.get("/ready")
    assert response.status_code == 200
    body = response.json()
    assert body["model_loaded"] is True
    assert body["status"] == "ok"
