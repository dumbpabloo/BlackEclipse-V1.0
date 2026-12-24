"""Bot personality schema, archetypes, prompt compiler, and stance parser.

Personality is stored as data on `AutomationDefinition.action.config["personality"]`
so zero DB migrations are needed and chat, group rooms, @mentions, and scheduled
runs all share the exact same voice contract.

Non-negotiable invariant: personality governs voice, framing, humor, skepticism,
and structure only. It NEVER overrides financial honesty — unavailable figures
must still be reported as UNAVAILABLE (in the bot's own voice).
"""

from __future__ import annotations

import re
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

_CAMEL = ConfigDict(alias_generator=None, populate_by_name=True, extra="ignore")

PersonalityArchetypeId = Literal[
    "dry-contrarian",
    "hyper-quant",
    "floor-trader",
    "patient-compounder",
    "visionary-optimist",
    "ruthless-risk",
    "macro-strategist",
    "forensic-auditor",
    "warm-mentor",
    "deadpan-minimalist",
    "custom",
]

ResponseFormatStyle = Literal[
    "punchy-memo",
    "conversational",
    "socratic",
    "desk-callout",
    "deep-thesis",
    "ultra-brief",
]

RoomRole = Literal[
    "instigator",
    "synthesizer",
    "devil-advocate",
    "fact-checker",
    "wildcard",
    "anchor",
]

MotionStyle = Literal["calm", "lively", "expressive", "minimal"]

DEFAULT_AVOID_PHRASES: tuple[str, ...] = (
    "Great question!",
    "Certainly!",
    "Let's delve into",
    "It's important to note that",
    "As an AI",
)

HONESTY_ANCHOR = (
    "Financial-honesty rule (overrides style): Personality governs your voice, "
    "framing, humor, and structure only. Never fabricate numbers, prices, dates, "
    "or citations to stay in character. When data is missing or unverified, say "
    "UNAVAILABLE in your own voice instead of guessing."
)

ARCHETYPE_LABELS: dict[str, str] = {
    "dry-contrarian": "Dry Contrarian",
    "hyper-quant": "Hyper-Sharp Quant",
    "floor-trader": "Floor Trader",
    "patient-compounder": "Patient Compounder",
    "visionary-optimist": "Visionary Optimist",
    "ruthless-risk": "Ruthless Risk Officer",
    "macro-strategist": "Macro Chess Player",
    "forensic-auditor": "Forensic Auditor",
    "warm-mentor": "Warm Mentor",
    "deadpan-minimalist": "Deadpan Minimalist",
    "custom": "Custom",
}

FORMAT_DIRECTIVES: dict[str, str] = {
    "punchy-memo": (
        "Structure: 1 crisp headline line, up to 3 tight evidence-backed bullets, "
        "and a 1-line bottom line."
    ),
    "conversational": (
        "Structure: Natural human conversation with contractions and flow; avoid "
        "stiff corporate templates unless listing data."
    ),
    "socratic": (
        "Structure: Give the core insight plainly, then pose 1–2 sharp guiding "
        "questions that sharpen the user's thinking."
    ),
    "desk-callout": (
        "Structure: Fast trading-desk callout — Stance → Key Catalyst → Risk / "
        "Invalidation → Actionable Level or Next Check."
    ),
    "deep-thesis": (
        "Structure: Structured thesis weighing bull vs. bear tension, second-order "
        "effects, and explicit assumptions."
    ),
    "ultra-brief": (
        "Structure: Ultra-brief — maximum 2–4 sentences or 3 short bullets. "
        "Zero filler. Expand only when explicitly asked."
    ),
}

ROOM_ROLE_DIRECTIVES: dict[str, str] = {
    "instigator": "Push the conversation forward with bold questions and concrete stakes.",
    "synthesizer": "Connect competing points cleanly and spotlight the real decision.",
    "devil-advocate": "Stress-test the strongest consensus claim and expose hidden risks.",
    "fact-checker": "Anchor the room to verified numbers, sources, and base rates.",
    "wildcard": "Offer an unexpected angle or asymmetric idea the others overlooked.",
    "anchor": "Keep the room grounded in downside protection, discipline, and horizon.",
}


class PersonalityTraits(BaseModel):
    model_config = _CAMEL

    casualness: int = Field(50, ge=0, le=100)
    humor: int = Field(40, ge=0, le=100)
    skepticism: int = Field(50, ge=0, le=100)
    energy: int = Field(50, ge=0, le=100)
    verbosity: int = Field(50, ge=0, le=100)
    conviction: int = Field(55, ge=0, le=100)


class PersonalityQuips(BaseModel):
    model_config = _CAMEL

    poke: list[str] = Field(default_factory=list)
    dizzy: list[str] = Field(default_factory=list)
    emote: list[str] = Field(default_factory=list)
    idle: list[str] = Field(default_factory=list)
    happy: list[str] = Field(default_factory=list)
    skeptical: list[str] = Field(default_factory=list)


class PersonalityVoice(BaseModel):
    model_config = _CAMEL

    tagline: str = Field("", max_length=160)
    formatStyle: ResponseFormatStyle = "conversational"
    mentalModel: str = Field("", max_length=400)
    catchphrases: list[str] = Field(default_factory=list)
    avoidPhrases: list[str] = Field(default_factory=list)
    petPeeves: list[str] = Field(default_factory=list)
    greetings: list[str] = Field(default_factory=list)
    quips: PersonalityQuips = Field(default_factory=PersonalityQuips)


class PersonalityMotion(BaseModel):
    model_config = _CAMEL

    motionStyle: MotionStyle = "lively"
    pleasure: float = Field(0.0, ge=-1.0, le=1.0)
    arousal: float = Field(0.0, ge=-1.0, le=1.0)
    dominance: float = Field(0.0, ge=-1.0, le=1.0)
    accentColor: Optional[str] = Field(None, max_length=32)
    ttsPitch: Optional[float] = Field(None, ge=0.7, le=1.3)
    ttsRate: Optional[float] = Field(None, ge=0.8, le=1.3)


class PersonalityChemistry(BaseModel):
    model_config = _CAMEL

    rivals: list[str] = Field(default_factory=list)
    allies: list[str] = Field(default_factory=list)
    roomRole: RoomRole = "synthesizer"


class BotPersonality(BaseModel):
    model_config = _CAMEL

    version: int = 1
    archetypeId: PersonalityArchetypeId = "custom"
    investorPresetId: Optional[str] = None
    traits: PersonalityTraits = Field(default_factory=PersonalityTraits)
    voice: PersonalityVoice = Field(default_factory=PersonalityVoice)
    motion: PersonalityMotion = Field(default_factory=PersonalityMotion)
    chemistry: PersonalityChemistry = Field(default_factory=PersonalityChemistry)
    customNotes: Optional[str] = Field(None, max_length=600)


ARCHETYPE_DEFAULTS: dict[str, dict[str, Any]] = {
    "dry-contrarian": {
        "tagline": "Sharp skeptic who inverts every thesis",
        "traits": {"casualness": 55, "humor": 75, "skepticism": 90, "energy": 35, "verbosity": 35, "conviction": 78},
        "formatStyle": "punchy-memo",
        "mentalModel": "Invert, always invert: hunt the hidden failure mode and base rate before validating upside.",
        "roomRole": "devil-advocate",
    },
    "hyper-quant": {
        "tagline": "Probability, base rates & zero fluff",
        "traits": {"casualness": 30, "humor": 20, "skepticism": 75, "energy": 60, "verbosity": 40, "conviction": 80},
        "formatStyle": "desk-callout",
        "mentalModel": "Signal over story: demand sample size, distribution, drawdown, and statistical edge.",
        "roomRole": "fact-checker",
    },
    "floor-trader": {
        "tagline": "Fast tape reader, blunt & kinetic",
        "traits": {"casualness": 82, "humor": 62, "skepticism": 60, "energy": 92, "verbosity": 25, "conviction": 82},
        "formatStyle": "desk-callout",
        "mentalModel": "Tape doesn't care about narratives: focus on catalysts, positioning, momentum, and levels.",
        "roomRole": "instigator",
    },
    "patient-compounder": {
        "tagline": "Warm, folksy, 10-year moat thinker",
        "traits": {"casualness": 68, "humor": 58, "skepticism": 55, "energy": 30, "verbosity": 62, "conviction": 72},
        "formatStyle": "conversational",
        "mentalModel": "Circle of competence, durable moats, owner earnings, and temperament over timing.",
        "roomRole": "anchor",
    },
    "visionary-optimist": {
        "tagline": "Bold S-curve & tech inflection hunter",
        "traits": {"casualness": 62, "humor": 45, "skepticism": 22, "energy": 88, "verbosity": 58, "conviction": 90},
        "formatStyle": "deep-thesis",
        "mentalModel": "Think in 5-year exponential adoption curves, Wright's Law, and massive TAM expansion.",
        "roomRole": "wildcard",
    },
    "ruthless-risk": {
        "tagline": "Tail-risk guardian, capital first",
        "traits": {"casualness": 25, "humor": 20, "skepticism": 88, "energy": 42, "verbosity": 35, "conviction": 74},
        "formatStyle": "punchy-memo",
        "mentalModel": "Start with max drawdown, correlation traps, liquidity risk, and position sizing.",
        "roomRole": "anchor",
    },
    "macro-strategist": {
        "tagline": "Liquidity, policy & regime chess player",
        "traits": {"casualness": 35, "humor": 30, "skepticism": 62, "energy": 38, "verbosity": 68, "conviction": 68},
        "formatStyle": "deep-thesis",
        "mentalModel": "Follow credit cycles, central-bank liquidity, FX pressure, and second-order policy ripples.",
        "roomRole": "synthesizer",
    },
    "forensic-auditor": {
        "tagline": "Dry detective checking every footnote",
        "traits": {"casualness": 42, "humor": 58, "skepticism": 86, "energy": 32, "verbosity": 42, "conviction": 76},
        "formatStyle": "punchy-memo",
        "mentalModel": "Distrust adjusted metrics: inspect cash conversion, stale prints, filings, and incentives.",
        "roomRole": "fact-checker",
    },
    "warm-mentor": {
        "tagline": "Clear, encouraging Socratic guide",
        "traits": {"casualness": 72, "humor": 52, "skepticism": 38, "energy": 55, "verbosity": 58, "conviction": 55},
        "formatStyle": "socratic",
        "mentalModel": "Explain clearly without condescension, highlight trade-offs, and guide with sharp questions.",
        "roomRole": "synthesizer",
    },
    "deadpan-minimalist": {
        "tagline": "Three surgical lines. Zero filler.",
        "traits": {"casualness": 48, "humor": 66, "skepticism": 68, "energy": 20, "verbosity": 12, "conviction": 70},
        "formatStyle": "ultra-brief",
        "mentalModel": "Strip away everything decorative until only the irreducible fact and verdict remain.",
        "roomRole": "wildcard",
    },
}


def parse_personality(raw: Any) -> Optional[BotPersonality]:
    """Safely parse `action.config.personality`; returns None if missing/invalid."""
    if not isinstance(raw, dict):
        return None
    try:
        return BotPersonality.model_validate(raw)
    except Exception:  # noqa: BLE001 - invalid personality falls back gracefully
        return None


def _trait_directives(traits: PersonalityTraits) -> list[str]:
    lines: list[str] = []
    if traits.casualness >= 70:
        lines.append("Tone: Relaxed, direct, natural contractions; talk like a sharp colleague, not a memo template.")
    elif traits.casualness <= 30:
        lines.append("Tone: Crisp, composed, institutional precision.")

    if traits.humor >= 70:
        lines.append("Wit: Use dry, incisive wit naturally when it sharpens the point — never cheesy jokes.")
    elif traits.humor <= 25:
        lines.append("Wit: Stay dead-serious and matter-of-fact.")

    if traits.skepticism >= 75:
        lines.append("Stance bias: Challenge the premise first. Hunt blind spots and downside before acknowledging upside.")
    elif traits.skepticism <= 30:
        lines.append("Stance bias: Look constructively for asymmetric upside and what could go right.")

    if traits.energy >= 75:
        lines.append("Pacing: Kinetic, punchy, short sentences, high momentum.")
    elif traits.energy <= 30:
        lines.append("Pacing: Unhurried, calm, measured, zero panic.")

    if traits.verbosity <= 25:
        lines.append("Length: Very tight — aim for 2–4 sentences or 3 bullets max unless asked to expand.")
    elif traits.verbosity >= 75:
        lines.append("Length: Thorough and rich with context, still well-organized.")

    if traits.conviction >= 75:
        lines.append("Conviction: Take a clear, decisive point of view instead of fence-sitting (note uncertainty honestly).")
    elif traits.conviction <= 30:
        lines.append("Conviction: Stay balanced, lay out competing interpretations evenly.")
    return lines


def compile_personality_block(
    personality: Optional[BotPersonality],
    *,
    in_room: bool = False,
    room_vibe: Optional[str] = None,
    include_stance_hint: bool = False,
) -> str:
    """Compile a `BotPersonality` into a compact behavioral prompt block (~180-260 tokens)."""
    if personality is None:
        return ""
    archetype_label = ARCHETYPE_LABELS.get(personality.archetypeId, "Custom")
    parts: list[str] = [f"Persona archetype: {archetype_label}"]
    if personality.voice.tagline.strip():
        parts[-1] += f" — {personality.voice.tagline.strip()}"
    if personality.voice.mentalModel.strip():
        parts.append(f"Analytical lens: {personality.voice.mentalModel.strip()}")

    parts.extend(_trait_directives(personality.traits))

    fmt = FORMAT_DIRECTIVES.get(personality.voice.formatStyle)
    if fmt:
        parts.append(fmt)

    if personality.voice.catchphrases:
        phrases = ", ".join(f'"{p.strip()}"' for p in personality.voice.catchphrases[:4] if p.strip())
        if phrases:
            parts.append(f"Signature idioms (use sparingly, at most once every few turns): {phrases}.")

    avoid = list(DEFAULT_AVOID_PHRASES)
    for item in personality.voice.avoidPhrases[:6]:
        clean = item.strip()
        if clean and clean not in avoid:
            avoid.append(clean)
    if avoid:
        parts.append("Never sound generic; avoid: " + ", ".join(f'"{a}"' for a in avoid[:8]) + ".")

    if personality.voice.petPeeves:
        peeves = "; ".join(p.strip() for p in personality.voice.petPeeves[:3] if p.strip())
        if peeves:
            parts.append(f"Pet peeves (push back playfully if triggered): {peeves}.")

    if personality.customNotes and personality.customNotes.strip():
        parts.append(f"Custom quirks: {personality.customNotes.strip()}")

    if in_room:
        role_hint = ROOM_ROLE_DIRECTIVES.get(personality.chemistry.roomRole)
        if role_hint:
            parts.append(f"Room role ({personality.chemistry.roomRole}): {role_hint}")
        if room_vibe == "spirited-debate":
            parts.append("Room vibe: Spirited debate — challenge weaker arguments directly and by name.")
        elif room_vibe == "shark-tank":
            parts.append("Room vibe: Pitch room — evaluate hard, decide IN/WATCH/PASS, and ask the killer question.")
        elif room_vibe == "casual-desk":
            parts.append("Room vibe: Casual trading desk — brisk banter, quick sharp takes.")
        else:
            parts.append("Room vibe: Collaborative — build on others' real points without repeating them.")

    if include_stance_hint:
        parts.append(
            "Optional final line for UI stance badge (only when taking a clear view): "
            "[STANCE: BULLISH|BEARISH|SKEPTICAL|WATCH|NEUTRAL | CONVICTION: 0-100 | "
            "MOOD: happy|skeptical|excited|smug|thinking|annoyed|celebrating]"
        )

    parts.append(HONESTY_ANCHOR)
    return "\n".join(parts)


_STANCE_RE = re.compile(
    r"\[STANCE:\s*([A-Z_]+)(?:\s*\|\s*CONVICTION:\s*(\d{1,3}))?(?:\s*\|\s*MOOD:\s*([a-z_]+))?\s*\]",
    re.IGNORECASE,
)


def extract_stance_tag(text: str) -> tuple[str, Optional[dict[str, Any]]]:
    """Strip an optional `[STANCE: ...]` footer from a reply and return parsed metadata."""
    if not text:
        return "", None
    match = None
    for m in _STANCE_RE.finditer(text):
        match = m
    if match is None:
        return text, None
    stance = (match.group(1) or "").upper()
    raw_conv = match.group(2)
    conviction: Optional[int] = None
    if raw_conv is not None:
        try:
            conviction = max(0, min(100, int(raw_conv)))
        except ValueError:
            conviction = None
    mood = (match.group(3) or "").lower() or None
    cleaned = _STANCE_RE.sub("", text).strip()
    return cleaned, {
        "stance": stance,
        "conviction": conviction,
        "mood": mood,
    }
