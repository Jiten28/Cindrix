"""Query routing: decide whether a message needs a tool (weather/crypto/search),
an active attachment (RAG/vision), a knowledge-base lookup (MSMARCO-XI), or a plain
conversational answer. A small planner model picks the tools (agents/planner.py);
the keyword rules below are only the fallback when no planner model is reachable."""

import logging
import re
from datetime import datetime
from typing import Dict, Generator, List, Optional
from zoneinfo import ZoneInfo

from app.ai.embeddings import embed_query, top_k_chunks
from app.ai.gemini_client import stream_gemini_vision
from app.ai.retry import stream_generation
from app.config import settings
from app.memory.attachment_store import get_active
from app.memory.conversation_store import recent_context
from app.tools.crypto import get_crypto_price
from app.tools.search import image_search, web_search
from app.tools.weather import fetch_weather, get_weather
from app.agents.planner import plan_tools
from app.rag import guardrails
from app.rag.ingest import default_index_path
from app.rag.vector_store import VectorStore

logger = logging.getLogger(__name__)

# Broad weather detection — catches "weather in X", city-first ("Hyderabad
# weather"), and Hindi ("दिल्ली का मौसम"). City extraction is a separate step
# (_extract_city); anything caught but not geocodable falls to the Gemini estimate.
_WEATHER_RE = re.compile(r"\bweather\b|\bforecast\b|मौसम", re.IGNORECASE)
_CRYPTO_RE = re.compile(r"\b(price of|cost of)\s+([a-zA-Z]+)", re.IGNORECASE)
_SEARCH_RE = re.compile(r"\bsearch(?: for)?\s+(.+)", re.IGNORECASE)
_IMAGE_RE = re.compile(r"\bimage(?:s)? of\s+(.+)", re.IGNORECASE)

# Cheap pre-check before the planner (an extra LLM round trip). Only messages
# that might need live data go to the planner; everything else streams straight
# away. Non-Latin, non-Devanagari scripts always go to the planner since these
# keywords can't cover them.
_MAYBE_TOOL_RE = re.compile(
    r"\b(weather|forecast|temperature|rain|raining|umbrella|humid|humidity|wind|snow|sunny|hot|cold|"
    r"mausam|barish|baarish|garmi|sardi|thand|"
    r"price|prices|rate|cost|worth|bitcoin|btc|ethereum|eth|solana|sol|crypto|coin|stock|share|nifty|sensex|"
    r"bhav|keemat|kimat|daam|"
    r"news|latest|recent|today|tonight|tomorrow|yesterday|week|now|current|currently|live|update|updates|"
    r"score|match|won|winner|result|results|election|release|released|launch|"
    r"search|google|look up|lookup|find|who is|what happened|"
    r"khabar|aaj|kal|abhi|"
    r"tiempo|clima|precio|noticias|hoy|m[ée]t[ée]o|prix|actualit[ée]s|aujourd|wetter|preis|nachrichten|heute|"
    r"20[2-3]\d)\b"
    r"|मौसम|बारिश|तापमान|कीमत|भाव|खबर|ख़बर|आज|कल|अभी|ताज़ा|ताजा",
    re.IGNORECASE,
)
_OTHER_SCRIPT_RE = re.compile(r"[^\x00-\x7F\u0900-\u097F\u00C0-\u024F\u2000-\u206F\u20B9°]")


def _maybe_needs_tool(text: str, context: str) -> bool:
    if _MAYBE_TOOL_RE.search(text) or _OTHER_SCRIPT_RE.search(text):
        return True
    # Short follow-ups ("and in Mumbai?", "what about Pune") after a tool answer.
    last_turns = context[-600:]
    return len(text.split()) <= 6 and bool(_MAYBE_TOOL_RE.search(last_turns))

_kb_store: Optional[VectorStore] = None
_kb_store_load_attempted = False

# Shared preamble for every prompt in this module. The identity clause is
# explicit on purpose: asked "who created you?", the underlying model otherwise
# answers with its own provider's name instead of the product's.
_PERSONA = (
    "You are Cindrix, a helpful, concise AI assistant. If you are asked about "
    "your own identity, you are Cindrix — you run on third-party language "
    "models but are not their default assistant, so never claim to be built by "
    "whoever trained them."
)


# Reply-language rule, decided per message. Hindi in (Devanagari or Roman
# Hinglish) -> Hinglish reply in Roman letters; English -> English only;
# any other language -> reply in that language.
_DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
_HINGLISH_WORDS = {
    "hai", "hain", "kya", "kyu", "kyun", "kaise", "kaisa", "kaisi", "kab", "kahan", "kitna", "kitne",
    "mera", "meri", "mere", "mujhe", "tera", "tumhara", "aap", "aapka", "tum", "hum", "humko",
    "batao", "bataiye", "bata", "karo", "karna", "kar", "raha", "rahi", "rahe", "tha", "thi", "hoga",
    "nahi", "nahin", "haan", "accha", "acha", "theek", "thik", "yaar", "bhai", "chahiye", "wala",
    "wali", "kuch", "aaj", "kal", "abhi", "matlab", "samjhao", "dikhao", "ke", "ka", "ki", "ko",
    "se", "mein", "par", "aur", "bhi", "sab", "kaun", "kon", "lagta", "hota", "hoti", "jao", "chalo",
}


def _is_hindi_input(text: str) -> bool:
    if _DEVANAGARI_RE.search(text):
        return True
    words = re.findall(r"[a-z]+", text.lower())
    hits = sum(1 for w in words if w in _HINGLISH_WORDS)
    return hits >= 2 or (hits == 1 and len(words) <= 3)


def _language_rule(text: str) -> str:
    if _is_hindi_input(text):
        return (" Language: the user wrote in Hindi, so reply in Hinglish — a natural mix of Hindi and "
                "English written only in Roman (English) letters, the way people text in India. "
                "Never use Devanagari script.")
    return (" Language: if the user wrote in English, reply only in English (no Hindi or Hinglish). "
            "If they wrote in another language (Spanish, Tamil, Japanese, etc.), reply in that same language and script.")


def get_kb_store() -> Optional[VectorStore]:
    """Lazily load the persisted MSMARCO-XI index once per process (cached).
    Returns None if no index has been built yet, so the app falls through to
    plain conversational answering."""
    global _kb_store, _kb_store_load_attempted
    if _kb_store_load_attempted:
        return _kb_store
    _kb_store_load_attempted = True
    path = default_index_path(settings.RAG_DATASET_LANGUAGE)
    if not VectorStore.exists(path):
        logger.info("[router] no knowledge-base index at %s yet — run `python -m app.rag.ingest` to build one", path)
        return None
    try:
        _kb_store = VectorStore.load(path)
        logger.info("[router] loaded knowledge-base index (%d chunks) from %s", len(_kb_store), path)
    except Exception as e:
        logger.error("[router] failed to load knowledge-base index at %s: %s", path, e)
        _kb_store = None
    return _kb_store


# City extraction patterns, tried in order. City names can be non-ASCII, so
# none restrict the capture to [a-zA-Z]:
#   1. Hindi postposition: "दिल्ली का मौसम"   2. English preposition: "weather in Delhi"
#   3. city-first: "Hyderabad weather"
_CITY_HINDI_RE = re.compile(r"(.+?)\s*(?:का|के|की|में)\s*(?:मौसम|तापमान)")
_CITY_PREP_RE = re.compile(r"\b(?:in|for|at|of)\s+(.+)", re.IGNORECASE)
_CITY_FIRST_RE = re.compile(r"(.+?)\s+(?:weather|forecast|temperature)\b", re.IGNORECASE)

# Filler words that can survive into a capture — stripped before geocoding.
_CITY_NOISE_RE = re.compile(
    r"\b(weather|forecast|temperature|today|tonight|tomorrow|right now|now|"
    r"currently|like|what'?s|whats|what|is|the|please|tell me|it|there|how|how'?s|"
    r"here|outside|near|me|where|i am|my|city|area|in|aaj|kal|kaisa|hai|"
    r"going to be|gonna be|will|be)\b|मौसम|तापमान|क्या|है|बताओ|बताइए",
    re.IGNORECASE,
)


def _clean_city(raw: str) -> str:
    """Strip filler/weather words and punctuation from a candidate city.
    Returns '' if nothing meaningful is left (caller uses the default)."""
    city = _CITY_NOISE_RE.sub("", raw)
    city = re.sub(r"\s+", " ", city).strip(" ?.!,-'\"")
    return city


def _extract_city(text: str, default: str = "your area") -> str:
    t = text.strip()
    for pattern in (_CITY_HINDI_RE, _CITY_PREP_RE, _CITY_FIRST_RE):
        match = pattern.search(t)
        if match:
            city = _clean_city(match.group(1))
            if city:
                return city
    return default


def detect_tool(user_input: str, attachment: Optional[Dict] = None) -> str:
    """Pure classification (no network calls) — mirrors the checks in
    stream_route_query so the analytics label matches what actually answered.
    knowledge_base_rag means the query was worth checking against the corpus;
    the turn can still decline or fall through to a conversational answer
    depending on how well the retrieved chunks score."""
    text = user_input.strip()
    if guardrails.is_unsafe(text):
        return "unsafe_declined"
    if _WEATHER_RE.search(text):
        return "weather"
    if _CRYPTO_RE.search(text):
        return "crypto"
    if _IMAGE_RE.search(text):
        return "image_search"
    if _SEARCH_RE.search(text):
        return "web_search"
    if attachment:
        if attachment["kind"] == "image":
            return "image_vision"
        if attachment["kind"] == "document":
            return "document_rag"
    if not guardrails.is_offtopic_for_kb(text, "general") and get_kb_store() is not None:
        return "knowledge_base_rag"
    return "general"


def route_query(user_input: str, history: List[Dict]) -> str:
    """Non-streaming route for tool-backed answers (weather/crypto/image-search).
    Web search is handled in stream_route_query since its answer is streamed
    through Gemini. Returns '' when the message isn't a tool query."""
    text = user_input.strip()

    if _WEATHER_RE.search(text):
        city = _extract_city(text)
        return get_weather(city)

    crypto_match = _CRYPTO_RE.search(text)
    if crypto_match:
        coin = crypto_match.group(2)
        result = get_crypto_price(coin)
        return result or f"Sorry, I couldn't find a price for '{coin}'."

    image_match = _IMAGE_RE.search(text)
    if image_match:
        results = image_search(image_match.group(1))
        if not results:
            return "No image results found (or image search isn't configured — see .env.example)."
        return "\n".join(f"- {r['title']}: {r['link']}" for r in results)

    return ""  # not a tool query — caller falls through to Gemini/search


def _today(timezone: Optional[str]) -> str:
    try:
        now = datetime.now(ZoneInfo(timezone)) if timezone else datetime.now(ZoneInfo("Asia/Kolkata"))
    except Exception:
        now = datetime.now(ZoneInfo("UTC"))
    return now.strftime("%A, %d %B %Y, %I:%M %p") + (f" ({timezone})" if timezone else "")


def _where(client: Dict) -> str:
    parts = []
    if client.get("lat") is not None:
        parts.append("The user's device location is shared, so use location 'CURRENT' for 'here' or 'today' without a place.")
    if client.get("home_city"):
        parts.append(f"The user's home city is {client['home_city']}.")
    if not parts:
        parts.append("The user's location is unknown.")
    return " ".join(parts)


_ASK_CITY = (
    "Which city should I check? You can also add your home city or turn on "
    "location in Settings, and I'll use it automatically next time."
)


def _run_tools(calls: List[Dict], client: Dict) -> Optional[List[str]]:
    """Run the planned tools. Returns text blocks for the answer prompt, or
    None when weather is needed but no location is known."""
    blocks = []
    for call in calls[:4]:
        name, args = call["name"], call.get("args") or {}
        if name == "get_weather":
            place = (args.get("location") or "").strip()
            day = args.get("day") or "now"
            if not place or place.upper() in {"CURRENT", "HERE", "MY LOCATION"}:
                if client.get("lat") is not None:
                    report = fetch_weather(lat=client["lat"], lon=client["lon"], day=day)
                    place = "the user's current location"
                elif client.get("home_city"):
                    place = client["home_city"]
                    report = fetch_weather(place=place, day=day)
                else:
                    if len(calls) == 1:
                        return None
                    continue
            else:
                report = fetch_weather(place=place, day=day)
            blocks.append(f"[Weather, asked for: {day}]\n" + (report or f"The weather lookup for {place} failed."))
        elif name == "get_crypto_price":
            coin = args.get("coin") or ""
            result = get_crypto_price(coin, args.get("currency") or "usd")
            blocks.append(f"[Crypto price]\n" + (result or f"The price lookup for {coin} failed."))
        elif name == "web_search":
            query = args.get("query") or ""
            results = web_search(query)
            if results:
                body = "\n\n".join(f"{r['title']}\n{r['link']}\n{r['snippet']}" for r in results)
            else:
                body = "The web search returned nothing (or search isn't configured)."
            blocks.append(f"[Web search: {query}]\n{body}")
    return blocks


def stream_route_query(
    user_input: str,
    user_id: str,
    conversation_id: str,
    model: Optional[str] = None,
    user_display_name: Optional[str] = None,
    client: Optional[Dict] = None,
    meta: Optional[Dict] = None,
) -> Generator[str, None, None]:
    """Streaming entry point for /api/chat. Tool answers are yielded as one
    chunk; model answers stream token by token.

    Order: unsafe-input guardrail, explicit tool intent (weather/crypto/search),
    active attachment (document -> RAG, image -> vision), knowledge-base RAG,
    then plain chat. A tool query still wins even with an attachment present."""
    if guardrails.is_unsafe(user_input):
        yield guardrails.UNSAFE_DECLINE_MESSAGE
        return

    client = client or {}
    meta = meta if meta is not None else {}
    today = _today(client.get("timezone"))
    persona = f"{_PERSONA}{_language_rule(user_input)} Today is {today}."
    name_context = f" The user's name is {user_display_name}." if user_display_name else ""
    context = recent_context(user_id, conversation_id)
    planner_context = context.rsplit("\n", 1)[0] if context.endswith(user_input) else context

    # Skip the planner call for plain greetings ("hi", "thanks") to save quota.
    is_small_talk = len(user_input.split()) <= 4 and guardrails._GREETING_RE.match(user_input.strip())
    if _IMAGE_RE.search(user_input):
        plan = None
    elif is_small_talk or not _maybe_needs_tool(user_input, planner_context):
        plan = []
    else:
        plan = plan_tools(user_input, planner_context, today, _where(client))

    if plan:
        meta["tool"] = "+".join(sorted({c["name"] for c in plan}))
        blocks = _run_tools(plan, client)
        if blocks is None:
            yield _ASK_CITY
            return
        prompt = (
            f"{persona}{name_context}\n\n"
            f"Conversation so far:\n{context}\n\n"
            f"Live data fetched just now:\n\n" + "\n\n".join(blocks) + "\n\n"
            f"Answer the user's latest message using this live data. Be natural and brief. Follow the "
            f"language rule above. "
            f"Name the place for weather. If a lookup failed, say so plainly and never guess numbers. "
            f"Add source links only for web search results: end with the 1–3 most useful ones as "
            f"markdown links. Don't add links for weather or crypto.\n\n"
            f"User: {user_input}\nCindrix:"
        )
        yield from stream_generation(prompt, model=model)
        return

    if plan is None:
        tool_answer = route_query(user_input, [])
        if tool_answer:
            yield tool_answer
            return

    search_match = _SEARCH_RE.search(user_input.strip()) if plan is None else None
    if search_match:
        query = search_match.group(1)
        results = web_search(query)
        if not results:
            yield "No search results found (or search isn't configured — see .env.example)."
            return
        context_block = "\n\n".join(
            f"{r['title']}\n{r['link']}\n{r['snippet']}" for r in results
        )
        prompt = (
            f"{persona}{name_context} "
            f"Use the following live web search results to answer the user's "
            f"question. Mention sources naturally where it helps, but keep it "
            f"conversational rather than a raw list.\n\n"
            f"Search results:\n{context_block}\n\n"
            f"User question: {query}\nCindrix:"
        )
        yield from stream_generation(prompt, model=model)
        return

    attachment = get_active(f"{user_id}:{conversation_id}")

    if attachment:
        if attachment["kind"] == "image":
            with open(attachment["filepath"], "rb") as f:
                image_bytes = f.read()
            yield from stream_gemini_vision(user_input, image_bytes, attachment["mime_type"], model=model)
            return

        if attachment["kind"] == "document":
            relevant_chunks = top_k_chunks(
                user_input, attachment["chunks"], attachment["embeddings"], k=4
            )
            context_block = "\n\n---\n\n".join(relevant_chunks)
            prompt = (
                f"{persona}{name_context} "
                f"The user has uploaded a document called '{attachment['filename']}'. Use the "
                f"following excerpts from it to answer their question. If the "
                f"excerpts don't contain the answer, say so rather than guessing.\n\n"
                f"Document excerpts:\n{context_block}\n\n"
                f"User question: {user_input}\nCindrix:"
            )
            yield from stream_generation(prompt, model=model)
            return

    # ---- knowledge-base RAG (MSMARCO-XI) -------------------------------
    # Only for queries worth checking against the corpus (is_offtopic_for_kb
    # screens out greetings/tool-shaped/trivial input) and only if an index
    # has been built — otherwise this block is a no-op and behavior falls
    # through to plain conversational.
    if not attachment and not guardrails.is_offtopic_for_kb(user_input, "general"):
        kb_store = get_kb_store()
        if kb_store is not None:
            query_vector = embed_query(user_input)
            if not query_vector:
                # Embedding failed (missing/limited key, quota, network). The
                # corpus may well hold the answer — we just can't look. Say so
                # distinctly instead of logging it as "corpus not relevant",
                # which reads as a retrieval result rather than an outage.
                logger.warning(
                    "[router] query embedding unavailable — skipping "
                    "knowledge-base retrieval and answering conversationally. "
                    "Check GOOGLE_API_KEY and its embedding quota. Query: %r",
                    user_input[:80],
                )
                retrieved = []
            else:
                retrieved = kb_store.search(query_vector, k=4)
            decision = guardrails.kb_decision(retrieved)
            top_score = retrieved[0][1] if retrieved else 0.0

            if decision == guardrails.KB_ANSWER:
                context_block = "\n\n---\n\n".join(text for text, _score, _meta in retrieved)
                prompt = (
                    f"{persona}{name_context} "
                    f"Use ONLY the following excerpts from the indexed knowledge base to "
                    f"answer the user's question. If the excerpts don't fully answer it, "
                    f"say what's missing rather than filling the gap with outside "
                    f"knowledge.\n\n"
                    f"Knowledge base excerpts:\n{context_block}\n\n"
                    f"User question: {user_input}\nCindrix:"
                )
                yield from stream_generation(prompt, model=model)
                return

            if decision == guardrails.KB_DECLINE:
                logger.info(
                    "[router] knowledge-base top score %.3f is below the "
                    "relevance floor but above the decline floor — declining "
                    "rather than answering from a weak match: %r",
                    top_score, user_input[:80],
                )
                yield guardrails.DECLINE_MESSAGE
                return

            # KB_FALLTHROUGH — the corpus isn't about this. Drop the retrieved
            # excerpts entirely so they can't leak into the answer, and let the
            # normal conversational path handle it. Only log a score when there
            # was a real search to score; the no-embedding case already warned.
            if retrieved:
                logger.info(
                    "[router] knowledge-base top score %.3f — corpus not relevant, "
                    "answering conversationally: %r", top_score, user_input[:80],
                )

    prompt = (
        f"{persona}{name_context}\n\n"
        f"Conversation so far:\n{context}\n\n"
        f"User: {user_input}\nCindrix:"
    )
    # Plain conversational answer — same provider chain as the RAG paths
    # (Groq primary, Gemini fallback, clean error if both fail). Most-hit path.
    yield from stream_generation(prompt, model=model)
