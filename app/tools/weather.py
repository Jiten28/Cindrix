"""Weather lookup: Open-Meteo first, wttr.in as a backup. Both are free and keyless.

fetch_weather() returns a short plain-text report (current conditions plus a
forecast) for the language model to phrase, or None if both services fail.
Weather is never guessed by a model."""

import logging
import time
from typing import Optional, Tuple

import requests

logger = logging.getLogger(__name__)

_GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
_FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
_WTTR_URL = "https://wttr.in/{}"
_TIMEOUT = 8
_HEADERS = {"User-Agent": "Cindrix/1.0 (weather lookup)"}

_WMO_CODE_TEXT = {
    0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast",
    45: "fog", 48: "rime fog",
    51: "light drizzle", 53: "drizzle", 55: "heavy drizzle",
    56: "freezing drizzle", 57: "heavy freezing drizzle",
    61: "light rain", 63: "rain", 65: "heavy rain",
    66: "freezing rain", 67: "heavy freezing rain",
    71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains",
    80: "light showers", 81: "showers", 82: "violent showers",
    85: "snow showers", 86: "heavy snow showers",
    95: "thunderstorm", 96: "thunderstorm with hail", 99: "thunderstorm with heavy hail",
}


def _wmo(code) -> str:
    try:
        return _WMO_CODE_TEXT.get(int(code), "mixed conditions")
    except (TypeError, ValueError):
        return "unknown conditions"


def _get(url: str, params: Optional[dict] = None, attempts: int = 2) -> Optional[dict]:
    for i in range(attempts):
        try:
            r = requests.get(url, params=params, headers=_HEADERS, timeout=_TIMEOUT)
            if r.status_code == 200:
                return r.json()
            logger.warning("[weather] %s returned %s", url, r.status_code)
        except Exception as e:  # noqa: BLE001
            logger.warning("[weather] %s failed: %s", url, e)
        if i + 1 < attempts:
            time.sleep(0.6)
    return None


def _geocode(place: str) -> Optional[Tuple[float, float, str]]:
    data = _get(_GEOCODE_URL, {"name": place, "count": 1, "language": "en", "format": "json"})
    results = (data or {}).get("results") or []
    if not results:
        return None
    top = results[0]
    parts = [top.get("name"), top.get("admin1"), top.get("country")]
    display = ", ".join(dict.fromkeys(p for p in parts if p))
    return float(top["latitude"]), float(top["longitude"]), display or place


def _open_meteo(lat: float, lon: float, label: str, day: str) -> Optional[str]:
    data = _get(_FORECAST_URL, {
        "latitude": lat, "longitude": lon, "timezone": "auto", "forecast_days": 7,
        "current": "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,precipitation",
        "daily": "temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code",
    })
    if not data or "current" not in data:
        return None
    c = data["current"]
    lines = [
        f"Location: {label}",
        f"Local time: {c.get('time', '')}",
        f"Now: {c.get('temperature_2m')}°C (feels like {c.get('apparent_temperature')}°C), "
        f"{_wmo(c.get('weather_code'))}, humidity {c.get('relative_humidity_2m')}%, "
        f"wind {c.get('wind_speed_10m')} km/h",
    ]
    d = data.get("daily") or {}
    dates = d.get("time") or []
    count = 7 if day == "week" else 2
    for i, date in enumerate(dates[:count]):
        name = "Today" if i == 0 else "Tomorrow" if i == 1 else date
        lines.append(
            f"{name} ({date}): {_wmo(d['weather_code'][i])}, "
            f"{d['temperature_2m_min'][i]}–{d['temperature_2m_max'][i]}°C, "
            f"chance of rain {d['precipitation_probability_max'][i]}%"
        )
    lines.append("Source: Open-Meteo")
    return "\n".join(lines)


def _wttr(query: str, day: str) -> Optional[str]:
    data = _get(_WTTR_URL.format(requests.utils.quote(query)), {"format": "j1"})
    if not data or not data.get("current_condition"):
        return None
    c = data["current_condition"][0]
    area = (data.get("nearest_area") or [{}])[0]
    name = ", ".join(x[0]["value"] for x in (area.get("areaName"), area.get("region"), area.get("country")) if x)
    desc = (c.get("weatherDesc") or [{"value": ""}])[0]["value"].lower()
    lines = [
        f"Location: {name or query}",
        f"Now: {c.get('temp_C')}°C (feels like {c.get('FeelsLikeC')}°C), {desc}, "
        f"humidity {c.get('humidity')}%, wind {c.get('windspeedKmph')} km/h",
    ]
    days = data.get("weather") or []
    count = 3 if day == "week" else 2
    for i, w in enumerate(days[:count]):
        rain = max((int(h.get("chanceofrain", 0)) for h in w.get("hourly", [])), default=0)
        name_ = "Today" if i == 0 else "Tomorrow" if i == 1 else w.get("date")
        lines.append(f"{name_} ({w.get('date')}): {w.get('mintempC')}–{w.get('maxtempC')}°C, chance of rain {rain}%")
    lines.append("Source: wttr.in")
    return "\n".join(lines)


def fetch_weather(place: Optional[str] = None, lat: Optional[float] = None,
                  lon: Optional[float] = None, day: str = "now") -> Optional[str]:
    """Weather report for a place name or coordinates; None if every service fails."""
    if lat is not None and lon is not None:
        report = _open_meteo(lat, lon, place or "your current location", day)
        return report or _wttr(f"{lat},{lon}", day)
    if not place:
        return None
    geo = _geocode(place)
    if geo:
        report = _open_meteo(geo[0], geo[1], geo[2], day)
        if report:
            return report
    return _wttr(place, day)


def get_weather(city: str) -> str:
    """Plain-text answer used by the keyword fallback path."""
    report = fetch_weather(place=city)
    if not report:
        return f"I couldn't reach the weather service for {city} just now. Please try again in a minute."
    return report.replace("Location: ", "Weather for ", 1)
