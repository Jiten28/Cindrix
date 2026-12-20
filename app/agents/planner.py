"""Tool planner: a small model reads the message (with recent conversation) and
decides which live-data tools to call, instead of matching keywords.

plan_tools() returns a list of {"name", "args"} (empty when no tool is needed),
or None if no planner model could be reached — the router then falls back to
its keyword rules."""

import json
import logging
from typing import Dict, List, Optional

import requests

from app.ai.mistral_client import ENDPOINT as MISTRAL_ENDPOINT
from app.config import settings

logger = logging.getLogger(__name__)

_GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions"

TOOLS = [
    {"type": "function", "function": {
        "name": "get_weather",
        "description": (
            "Live weather and forecast. Use for anything about weather, temperature, heat, cold, "
            "rain, humidity, wind, umbrellas, or whether it's a good time to go outside — in any language."
        ),
        "parameters": {"type": "object", "properties": {
            "location": {"type": "string", "description": (
                "Place name in English, e.g. 'Hyderabad' or 'Paris, France'. Use 'CURRENT' when the user "
                "means where they are (here, near me, my city, my area, outside, today without a place)."
            )},
            "day": {"type": "string", "enum": ["now", "today", "tomorrow", "week"]},
        }, "required": ["location"]},
    }},
    {"type": "function", "function": {
        "name": "get_crypto_price",
        "description": "Live price of a cryptocurrency such as Bitcoin, Ethereum or Solana.",
        "parameters": {"type": "object", "properties": {
            "coin": {"type": "string", "description": "Coin name or symbol, e.g. 'bitcoin' or 'eth'."},
            "currency": {"type": "string", "enum": ["usd", "inr", "eur", "gbp"]},
        }, "required": ["coin"]},
    }},
    {"type": "function", "function": {
        "name": "web_search",
        "description": (
            "Search the web. Use for anything current or that you might not know reliably: news, "
            "sports scores, people in office, prices of products or stocks, launches, events, laws, "
            "businesses, opening hours, or facts that may have changed recently."
        ),
        "parameters": {"type": "object", "properties": {
            "query": {"type": "string", "description": "A short, focused search query in English."},
        }, "required": ["query"]},
    }},
]

_SYSTEM = (
    "You route messages for Cindrix, an AI assistant. Decide which tools, if any, are needed to "
    "answer the user's LATEST message well, and call them. Call no tool for greetings, chit-chat, "
    "writing, coding, maths, explanations of stable concepts, or questions about an uploaded file. "
    "Use the conversation to resolve follow-ups (e.g. 'and tomorrow?' after a weather question "
    "means the same place, day 'tomorrow'). Today is {today}. {where}"
)


def _post(endpoint: str, key: str, model: str, messages: list) -> Optional[List[Dict]]:
    body = {"model": model, "messages": messages, "tools": TOOLS, "tool_choice": "auto", "temperature": 0}
    if "gpt-oss" in model:
        body["reasoning_effort"] = "low"
    r = requests.post(endpoint, timeout=(8, 20), json=body,
                      headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    if r.status_code != 200:
        logger.warning("[planner] %s HTTP %s: %s", model, r.status_code, r.text[:200])
        return None
    msg = ((r.json().get("choices") or [{}])[0]).get("message") or {}
    calls = []
    for tc in msg.get("tool_calls") or []:
        fn = tc.get("function") or {}
        try:
            args = json.loads(fn.get("arguments") or "{}")
        except json.JSONDecodeError:
            args = {}
        if fn.get("name") in {t["function"]["name"] for t in TOOLS}:
            calls.append({"name": fn["name"], "args": args})
    return calls


def plan_tools(user_input: str, context: str, today: str, where: str) -> Optional[List[Dict]]:
    messages = [{"role": "system", "content": _SYSTEM.format(today=today, where=where)}]
    if context:
        messages.append({"role": "user", "content": f"Earlier conversation, for reference only:\n{context[-2500:]}"})
    messages.append({"role": "user", "content": user_input})

    attempts = []
    if settings.GROQ_API_KEY:
        attempts.append((_GROQ_ENDPOINT, settings.GROQ_API_KEY, settings.PLANNER_MODEL))
    if settings.MISTRAL_API_KEY:
        attempts.append((MISTRAL_ENDPOINT, settings.MISTRAL_API_KEY, settings.MISTRAL_MODEL))
    for endpoint, key, model in attempts:
        try:
            calls = _post(endpoint, key, model, messages)
            if calls is not None:
                logger.info("[planner] %s -> %s", model, [c["name"] for c in calls] or "no tools")
                return calls
        except requests.RequestException as e:
            logger.warning("[planner] %s failed: %s", model, e)
    return None
