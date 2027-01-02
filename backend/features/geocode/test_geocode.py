"""Tests for localized weather labels in ``backend/features/geocode/router.py``."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.features.geocode import router as geocode

_WEATHER_LABELS_JSON = (
    Path(__file__).resolve().parents[3] / "src" / "lib" / "weather-labels.json"
)


class _FakeResponse:
    def __init__(self, payload: dict[str, Any]) -> None:
        self._payload = payload

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict[str, Any]:
        return self._payload


class _FakeHttpClient:
    def __init__(self, weather_code: int) -> None:
        self.weather_code = weather_code

    async def get(self, url: str, params: dict[str, Any] | None = None) -> _FakeResponse:
        if url == geocode.OPEN_METEO_GEOCODING_URL:
            return _FakeResponse({"results": [{"latitude": 39.9, "longitude": 116.4}]})
        if url in (geocode.OPEN_METEO_FORECAST_URL, geocode.OPEN_METEO_ARCHIVE_URL):
            return _FakeResponse(
                {
                    "daily": {
                        "weather_code": [self.weather_code],
                        "temperature_2m_min": [4.0],
                        "temperature_2m_max": [10.0],
                    }
                }
            )
        raise AssertionError(f"unexpected URL: {url}")


def _client(monkeypatch: pytest.MonkeyPatch, weather_code: int) -> TestClient:
    client = _FakeHttpClient(weather_code)

    async def _get_client() -> _FakeHttpClient:
        return client

    monkeypatch.setattr(geocode, "_network_disabled", lambda: False)
    monkeypatch.setattr(geocode, "_get_httpx_client", _get_client)
    app = FastAPI()
    app.include_router(geocode.router, prefix="/api")
    return TestClient(app)


@pytest.mark.parametrize(
    ("code", "zh_label", "en_label"),
    [
        (0, "晴朗", "Clear"),
        (1, "少云", "Mainly clear"),
        (2, "多云", "Partly cloudy"),
        (3, "阴", "Overcast"),
        (45, "雾", "Fog"),
        (51, "毛毛雨", "Light drizzle"),
        (61, "小雨", "Light rain"),
        (63, "中雨", "Rain"),
        (65, "大雨", "Heavy rain"),
        (71, "小雪", "Light snow"),
        (95, "雷阵雨", "Thunderstorm"),
    ],
)
def test_weather_localizes_zh_default_and_en_explicit(
    monkeypatch: pytest.MonkeyPatch, code: int, zh_label: str, en_label: str
) -> None:
    client = _client(monkeypatch, code)

    default_resp = client.get("/api/weather", params={"location": "Beijing"})
    assert default_resp.status_code == 200
    assert default_resp.json()["data"] == f"{zh_label}, 4℃-10℃"

    zh_resp = client.get("/api/weather", params={"location": "Beijing", "lang": "zh-CN"})
    assert zh_resp.json()["data"] == f"{zh_label}, 4℃-10℃"

    en_resp = client.get("/api/weather", params={"location": "Beijing", "lang": "en"})
    assert en_resp.json()["data"] == f"{en_label}, 4℃-10℃"

    en_us_resp = client.get("/api/weather", params={"location": "Beijing", "lang": "en-US"})
    assert en_us_resp.json()["data"] == f"{en_label}, 4℃-10℃"


def test_weather_label_unknown_code_fallback_by_lang() -> None:
    assert geocode._weather_label(999, lang="zh") == "天气"
    assert geocode._weather_label(999, lang="en") == "Weather"
    assert geocode._weather_label("bad", lang="zh") == "天气"


def test_frontend_weather_labels_stay_in_sync_with_backend_wmo_tables() -> None:
    payload = json.loads(_WEATHER_LABELS_JSON.read_text(encoding="utf-8"))
    en_to_zh: dict[str, str] = payload["enToZh"]
    zh_to_en: dict[str, str] = payload["zhToEn"]

    valid_en_by_zh: dict[str, set[str]] = {}
    for code, en_label in geocode.WEATHER_CODE_LABELS.items():
        zh_label = geocode.WEATHER_CODE_LABELS_ZH[code]
        assert en_to_zh.get(en_label) == zh_label, (
            f"WMO {code} ({en_label!r}): frontend enToZh={en_to_zh.get(en_label)!r} "
            f"!= backend {zh_label!r}"
        )
        valid_en_by_zh.setdefault(zh_label, set()).add(en_label)

    for zh_label, valid_en_labels in valid_en_by_zh.items():
        assert zh_to_en.get(zh_label) in valid_en_labels, (
            f"Backend ZH label {zh_label!r}: frontend zhToEn={zh_to_en.get(zh_label)!r} "
            f"not in backend English labels {sorted(valid_en_labels)}"
        )
