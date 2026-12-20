"""Text-to-speech: Piper (free, runs on the server) and Sarvam (user's own key).

Piper is the default. Voice models are downloaded from Hugging Face the first
time they're used and cached under PIPER_VOICE_DIR, so the image stays small and
a persistent disk keeps them across restarts. Sarvam is used only when a request
carries an API key (the user's own, sent from Settings) or the server has one
and SARVAM_TTS_USE_SERVER_KEY is on.
"""

import base64
import io
import logging
import os
import re
import threading
import wave
from collections import OrderedDict
from typing import Optional

import requests

from app.config import settings

logger = logging.getLogger(__name__)

_HF_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main"

PIPER_VOICES = [
    {"id": "en_GB-alan-medium", "label": "Alan (British, male)", "lang": "en",
     "path": "en/en_GB/alan/medium/en_GB-alan-medium"},
    {"id": "en_US-ryan-medium", "label": "Ryan (American, male)", "lang": "en",
     "path": "en/en_US/ryan/medium/en_US-ryan-medium"},
    {"id": "en_GB-cori-medium", "label": "Cori (British, female)", "lang": "en",
     "path": "en/en_GB/cori/medium/en_GB-cori-medium"},
    {"id": "en_US-lessac-medium", "label": "Lessac (American, female)", "lang": "en",
     "path": "en/en_US/lessac/medium/en_US-lessac-medium"},
    {"id": "hi_IN-rohan-medium", "label": "Rohan (Hindi, male)", "lang": "hi",
     "path": "hi/hi_IN/rohan/medium/hi_IN-rohan-medium"},
    {"id": "hi_IN-pratham-medium", "label": "Pratham (Hindi, male)", "lang": "hi",
     "path": "hi/hi_IN/pratham/medium/hi_IN-pratham-medium"},
    {"id": "hi_IN-priyamvada-medium", "label": "Priyamvada (Hindi, female)", "lang": "hi",
     "path": "hi/hi_IN/priyamvada/medium/hi_IN-priyamvada-medium"},
]
_PIPER_BY_ID = {v["id"]: v for v in PIPER_VOICES}
DEFAULT_PIPER_EN = "en_GB-alan-medium"
DEFAULT_PIPER_HI = "hi_IN-rohan-medium"

# Sarvam bulbul:v3 speakers (a short list; the API has more).
SARVAM_SPEAKERS = [
    {"id": "shubh", "label": "Shubh (male)"},
    {"id": "aditya", "label": "Aditya (male)"},
    {"id": "rahul", "label": "Rahul (male)"},
    {"id": "priya", "label": "Priya (female)"},
    {"id": "ritu", "label": "Ritu (female)"},
    {"id": "neha", "label": "Neha (female)"},
    {"id": "kavya", "label": "Kavya (female)"},
]
_SARVAM_ENDPOINT = "https://api.sarvam.ai/text-to-speech"
_MAX_CHARS = 2400

_voice_cache: "OrderedDict[str, object]" = OrderedDict()
_cache_lock = threading.Lock()
_download_locks: dict = {}


class TTSError(Exception):
    """Carries a message that's safe to show the user."""


def is_hindi(text: str) -> bool:
    deva = len(re.findall(r"[\u0900-\u097F]", text))
    if not deva:
        return False
    return deva >= len(re.findall(r"[A-Za-z]", text))


def clean_for_speech(text: str) -> str:
    text = re.sub(r"```[\s\S]*?```", " ", text)
    text = re.sub(r"!\[[^\]]*\]\([^)]+\)", " ", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"[*_#>|]+", " ", text)
    text = re.sub(r"https?://\S+", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:_MAX_CHARS]


# ---------- Piper ----------

def _voice_files(voice_id: str) -> tuple[str, str]:
    os.makedirs(settings.PIPER_VOICE_DIR, exist_ok=True)
    base = os.path.join(settings.PIPER_VOICE_DIR, voice_id)
    return base + ".onnx", base + ".onnx.json"


def _download(url: str, dest: str) -> None:
    tmp = dest + ".part"
    with requests.get(url, stream=True, timeout=60) as r:
        r.raise_for_status()
        with open(tmp, "wb") as f:
            for chunk in r.iter_content(chunk_size=1 << 20):
                f.write(chunk)
    os.replace(tmp, dest)


def _ensure_downloaded(voice_id: str) -> tuple[str, str]:
    voice = _PIPER_BY_ID[voice_id]
    model_path, config_path = _voice_files(voice_id)
    lock = _download_locks.setdefault(voice_id, threading.Lock())
    with lock:
        for suffix, dest in ((".onnx", model_path), (".onnx.json", config_path)):
            if not os.path.exists(dest):
                logger.info("[tts] downloading Piper voice %s%s", voice_id, suffix)
                _download(f"{_HF_BASE}/{voice['path']}{suffix}", dest)
    return model_path, config_path


def _load_piper(voice_id: str):
    with _cache_lock:
        if voice_id in _voice_cache:
            _voice_cache.move_to_end(voice_id)
            return _voice_cache[voice_id]
    try:
        from piper_tts import PiperVoice
    except ImportError:  # older package name
        from piper import PiperVoice  # type: ignore
    model_path, config_path = _ensure_downloaded(voice_id)
    voice = PiperVoice.load(model_path, config_path=config_path)
    with _cache_lock:
        _voice_cache[voice_id] = voice
        while len(_voice_cache) > settings.PIPER_MAX_LOADED_VOICES:
            _voice_cache.popitem(last=False)
    return voice


def warm_up(voice_id: Optional[str] = None) -> None:
    """Load a Piper voice in the background so the first reply isn't slow."""
    voice_id = voice_id if voice_id in _PIPER_BY_ID else DEFAULT_PIPER_EN

    def _load():
        try:
            _load_piper(voice_id)
        except Exception as e:  # noqa: BLE001
            logger.warning("[tts] warm-up failed for %s: %s", voice_id, e)

    threading.Thread(target=_load, daemon=True).start()


def synthesize_piper(text: str, voice_en: Optional[str], voice_hi: Optional[str]) -> bytes:
    hindi = is_hindi(text)
    if hindi:
        voice_id = voice_hi if voice_hi in _PIPER_BY_ID and _PIPER_BY_ID[voice_hi]["lang"] == "hi" else DEFAULT_PIPER_HI
    else:
        voice_id = voice_en if voice_en in _PIPER_BY_ID and _PIPER_BY_ID[voice_en]["lang"] == "en" else DEFAULT_PIPER_EN
    try:
        voice = _load_piper(voice_id)
    except requests.RequestException as e:
        logger.error("[tts] Piper voice download failed for %s: %s", voice_id, e)
        raise TTSError("Couldn't download the voice model. Try again in a moment.")
    except Exception as e:  # noqa: BLE001
        logger.exception("[tts] Piper load failed for %s: %s", voice_id, e)
        raise TTSError("The voice engine isn't available on the server.")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav:
        voice.synthesize_wav(text, wav)
    return buf.getvalue()


# ---------- Sarvam ----------

def synthesize_sarvam(text: str, api_key: str, speaker: Optional[str]) -> bytes:
    speaker = speaker if speaker in {s["id"] for s in SARVAM_SPEAKERS} else "shubh"
    try:
        r = requests.post(
            _SARVAM_ENDPOINT,
            headers={"api-subscription-key": api_key, "Content-Type": "application/json"},
            json={
                "text": text,
                "target_language_code": "hi-IN" if is_hindi(text) else "en-IN",
                "speaker": speaker,
                "model": settings.SARVAM_TTS_MODEL,
            },
            timeout=30,
        )
    except requests.RequestException as e:
        logger.error("[tts] Sarvam request failed: %s", e)
        raise TTSError("Couldn't reach Sarvam. Try again in a moment.")
    if r.status_code != 200:
        logger.error("[tts] Sarvam error %s: %s", r.status_code, r.text[:300])
        raise TTSError({
            401: "Your Sarvam API key was rejected. Check it in Settings.",
            403: "Your Sarvam API key was rejected. Check it in Settings.",
            429: "Your Sarvam quota is used up or rate-limited.",
        }.get(r.status_code, "Sarvam couldn't generate speech right now."))
    audios = (r.json() or {}).get("audios") or []
    if not audios:
        raise TTSError("Sarvam returned no audio.")
    return base64.b64decode("".join(audios))


def resolve_sarvam_key(user_key: Optional[str]) -> Optional[str]:
    key = (user_key or "").strip()
    if key:
        return key
    if settings.SARVAM_USE_SERVER_KEY and settings.SARVAM_API_KEY:
        return settings.SARVAM_API_KEY
    return None


def synthesize(text: str, provider: str, *, voice_en=None, voice_hi=None,
               speaker=None, user_key=None) -> bytes:
    text = clean_for_speech(text)
    if not text:
        raise TTSError("Nothing to say.")
    if provider == "sarvam":
        key = resolve_sarvam_key(user_key)
        if not key:
            raise TTSError("Add your Sarvam API key in Settings to use Sarvam voices.")
        return synthesize_sarvam(text, key, speaker)
    return synthesize_piper(text, voice_en, voice_hi)
