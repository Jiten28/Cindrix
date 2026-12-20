"""Mistral API client (OpenAI-compatible chat completions).

Used as the free fallback when Groq's daily limit runs out. Never raises; errors
come back as "(Mistral error: ...)" so retry.py treats them like the others."""

import json
import logging
from typing import Generator, Optional

import requests

from app.config import settings

logger = logging.getLogger(__name__)

ENDPOINT = "https://api.mistral.ai/v1/chat/completions"
_TIMEOUT = (10, 40)


def _headers() -> dict:
    return {"Authorization": f"Bearer {settings.MISTRAL_API_KEY}", "Content-Type": "application/json"}


def call_mistral(prompt: str, model: Optional[str] = None) -> str:
    if not settings.MISTRAL_API_KEY:
        return "(Mistral error: not configured — missing MISTRAL_API_KEY)"
    try:
        r = requests.post(ENDPOINT, headers=_headers(), timeout=_TIMEOUT, json={
            "model": model or settings.MISTRAL_MODEL,
            "messages": [{"role": "user", "content": prompt}],
        })
        if r.status_code != 200:
            logger.error("[mistral] HTTP %s: %s", r.status_code, r.text[:300])
            return f"(Mistral error: {r.status_code} {r.text[:200]})"
        choices = r.json().get("choices") or []
        return (choices[0].get("message", {}).get("content") or "").strip() if choices else "(Mistral error: empty response)"
    except requests.exceptions.Timeout:
        return "(Mistral error: timeout)"
    except requests.exceptions.RequestException as e:
        return f"(Mistral error: {e})"


def stream_mistral(prompt: str, model: Optional[str] = None) -> Generator[str, None, None]:
    if not settings.MISTRAL_API_KEY:
        yield "(Mistral error: not configured — missing MISTRAL_API_KEY)"
        return
    try:
        r = requests.post(ENDPOINT, headers=_headers(), stream=True, timeout=_TIMEOUT, json={
            "model": model or settings.MISTRAL_MODEL,
            "messages": [{"role": "user", "content": prompt}],
            "stream": True,
        })
        if r.status_code != 200:
            logger.error("[mistral] HTTP %s: %s", r.status_code, r.text[:300])
            yield f"(Mistral error: {r.status_code} {r.text[:200]})"
            return
        for line in r.iter_lines(decode_unicode=False):
            if not line:
                continue
            line = line.decode("utf-8")
            if not line.startswith("data: "):
                continue
            payload = line[6:]
            if payload.strip() == "[DONE]":
                break
            try:
                event = json.loads(payload)
            except json.JSONDecodeError:
                continue
            choices = event.get("choices") or []
            text = (choices[0].get("delta") or {}).get("content") if choices else None
            if text:
                yield text
    except requests.exceptions.Timeout:
        yield "(Mistral error: timeout)"
    except requests.exceptions.RequestException as e:
        yield f"(Mistral error: {e})"
