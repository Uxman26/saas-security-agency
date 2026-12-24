from unittest.mock import patch

from app.services.geocode_service import _friendly_place_name, reverse_geocode


def test_reverse_geocode_rejects_invalid_coordinates():
    assert reverse_geocode(None, -0.1) is None
    assert reverse_geocode(120, 0) is None


def test_friendly_place_name_uses_street_and_postcode():
    assert (
        _friendly_place_name(
            {
                "name": "Asda",
                "display_name": "Asda, Station Road, Harrow, Greater London, England, HA1 1BB, United Kingdom",
                "address": {
                    "shop": "Asda",
                    "house_number": "12",
                    "road": "Station Road",
                    "suburb": "Harrow",
                    "city": "Harrow",
                    "postcode": "HA1 1BB",
                    "country": "United Kingdom",
                },
            }
        )
        == "Asda, 12 Station Road, Harrow, HA1 1BB"
    )


def test_incident_location_endpoint_returns_place_name():
    from fastapi.testclient import TestClient
    from app.main import app
    from app.auth import get_current_user
    from types import SimpleNamespace

    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=1)
    try:
        with patch("app.services.geocode_service.reverse_geocode", return_value="Parr Road, Harrow, HA7 1QP"):
            client = TestClient(app)
            response = client.get("/incidents/location", params={"lat": 51.60427, "lng": -0.295491})
        assert response.status_code == 200
        assert response.json()["location_name"] == "Parr Road, Harrow, HA7 1QP"
        bad = client.get("/incidents/location", params={"lat": 120, "lng": 0})
        assert bad.status_code == 400
    finally:
        app.dependency_overrides.pop(get_current_user, None)
