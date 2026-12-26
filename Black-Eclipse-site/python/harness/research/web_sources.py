"""Source model: classification, entity resolution, ranking, news dedup.

Deterministic, explainable, no model. These functions turn a URL/domain into a
`SourceType`, resolve a company alias into one canonical entity, score a source
for a research type, and detect syndicated news so ten copies of one Reuters
story are not counted as ten independent sources.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Optional
from urllib.parse import urlparse

from .web_contracts import (
    Authority,
    PRIMARY_SOURCE_TYPES,
    Source,
    SourceType,
    authority_for,
    content_hash,
    source_id,
)

# ── Domain → source type ────────────────────────────────────────────────────────

_GOV_SUFFIXES = (".gov", ".gov.uk", ".gc.ca", ".gov.au", ".mil")
_REGULATOR_HINTS = (
    "sec.gov", "esma.europa.eu", "fca.org.uk", "ftc.gov", "europa.eu", "fdic.gov",
    "cfpb.gov", "finra.org", "occ.gov", "federalreserve.gov", "treasury.gov",
)
_FILING_HOSTS = (
    "sec.gov", "data.sec.gov", "companieshouse.gov.uk", "sedar.com", "mops.twse.com.tw",
    "dart.fss.or.kr", "tdnet.info", "asx.com.au",
)
_IR_HINTS = ("investor", "ir.", "investors.", "ir-", "shareholder", "annualreport")
_ACADEMIC_HINTS = (
    "arxiv.org", "doi.org", "ncbi.nlm.nih.gov", "pubmed", "springer.com", "sciencedirect.com",
    "nature.com", "science.org", "jstor.org", "ssrn.com", "semanticscholar.org", "openalex.org",
    "crossref.org", ".edu",
)
_FINANCIAL_DATA_HINTS = ("bloomberg.com", "reuters.com/markets", "wsj.com", "ft.com", "fool.com", "morningstar.com", "stockanalysis.com", "finance.yahoo.com", "marketwatch.com")
_NEWS_HINTS = ("reuters.com", "apnews.com", "bbc.", "nytimes.com", "cnbc.com", "bloomberg.com", "wsj.com", "ft.com", "theguardian.com", "aljazeera.com", "forbes.com", "businessinsider.com", "techcrunch.com")
_ANALYST_HINTS = ("morganstanley.com", "goldmansachs.com", "jpmorgan.com", "seekingalpha.com", "barrons.com", "zacks.com")
_INDUSTRY_HINTS = ("gartner.com", "mckinsey.com", "idc.com", "cbinsights.com", "statista.com", "deloitte.com", "pwc.com")
_WIKI_HINTS = ("wikipedia.org", "wikiwand.com", "fandom.com", "britannica.com")
# Learning-resource hints. These are checked BEFORE the social/forum/academic
# families so `youtube.com` is a VIDEO and `github.com` a REPOSITORY, not
# "social" — a learning objective ranks them by source-specific criteria.
_VIDEO_HINTS = (
    "youtube.com", "youtu.be", "youtube-nocookie.com", "vimeo.com",
    "ted.com", "bilibili.com",
)
_COURSE_HINTS = (
    "coursera.org", "edx.org", "udacity.com", "khanacademy.org", "ocw.mit.edu",
    "class-central.com", "futurelearn.com", "pluralsight.com", "datacamp.com",
    "brilliant.org", "codecademy.com", "freecodecamp.org", "openstax.org",
    "nptel.ac.in", "swayam.gov.in", "alison.com", "skillshare.com",
)
_REPO_HINTS = (
    "github.com", "gitlab.com", "bitbucket.org", "sourceforge.net", "codeberg.org",
    "huggingface.co", "kaggle.com", "colab.research.google.com",
)
_DOCS_HINTS = (
    "docs.", "/docs", "readthedocs.io", "developer.mozilla.org", "devdocs.io",
    "man7.org", "tutorialspoint.com", "geeksforgeeks.org", "w3schools.com",
    "learn.microsoft.com", "cloud.google.com", "developer.apple.com",
)
_DATASET_HINTS = ("dataset", "data.gov", "ourworldindata.org", "worldbank.org", "imf.org", "eurostat", "datahub.io")
_PODCAST_HINTS = ("podcast", "spotify.com/episode", "anchor.fm", "buzzsprout.com", "libsyn.com")
_SOCIAL_HINTS = ("twitter.com", "x.com", "facebook.com", "linkedin.com", "instagram.com", "tiktok.com", "reddit.com", "threads.net", "mastodon")
_FORUM_HINTS = ("stackexchange.com", "quora.com", "news.ycombinator.com", "discourse", "forum")
_BLOG_HINTS = ("medium.com", "substack.com", "blogspot", "wordpress.com", "dev.to")


def _host(url_or_domain: str) -> str:
    value = (url_or_domain or "").strip().lower()
    if "://" in value:
        try:
            return urlparse(value).netloc.lower().replace("www.", "")
        except Exception:  # noqa: BLE001
            return ""
    return value.replace("www.", "")


def classify_source_type(domain_or_url: str, url: str = "") -> SourceType:
    """Deterministically classify a source. Unknown when nothing matches."""
    host = _host(domain_or_url) or _host(url)
    full = (url or domain_or_url or "").lower()
    if not host:
        return SourceType.UNKNOWN

    if host in _FILING_HOSTS or any(host.endswith(s) for s in _GOV_SUFFIXES):
        # A government domain is GOVERNMENT unless it is a known regulator.
        if any(r in host for r in _REGULATOR_HINTS):
            return SourceType.REGULATOR
        return SourceType.GOVERNMENT
    if any(r in host for r in _REGULATOR_HINTS):
        return SourceType.REGULATOR
    if any(h in full for h in _IR_HINTS):
        return SourceType.INVESTOR_RELATIONS
    if any(w in host for w in _WIKI_HINTS):
        return SourceType.WIKI
    # Learning-resource families come before social/forum/academic so a video,
    # course, repository, doc page or dataset is typed for its own ranking table.
    if any(h in host for h in _VIDEO_HINTS):
        return SourceType.VIDEO
    if any(h in host for h in _COURSE_HINTS):
        return SourceType.COURSE
    if any(h in host for h in _REPO_HINTS):
        return SourceType.REPOSITORY
    if any(h in full for h in _DOCS_HINTS):
        return SourceType.DOCUMENTATION
    if any(h in full for h in _PODCAST_HINTS):
        return SourceType.PODCAST
    if any(h in host for h in _DATASET_HINTS):
        return SourceType.DATASET
    if any(h in host for h in _SOCIAL_HINTS):
        return SourceType.SOCIAL
    if any(h in host for h in _FORUM_HINTS):
        return SourceType.FORUM
    if any(h in host for h in _ACADEMIC_HINTS) or host.endswith(".edu"):
        return SourceType.ACADEMIC
    if any(h in host for h in _ANALYST_HINTS):
        return SourceType.ANALYST
    if any(h in host for h in _INDUSTRY_HINTS):
        return SourceType.INDUSTRY
    if any(h in host for h in _FINANCIAL_DATA_HINTS):
        return SourceType.FINANCIAL_DATA
    if any(h in host for h in _NEWS_HINTS):
        return SourceType.NEWS
    if any(h in host for h in _BLOG_HINTS):
        return SourceType.BLOG
    return SourceType.UNKNOWN


def publisher_for(domain: str) -> str:
    """A human-readable publisher name from a domain (best effort, never invented)."""
    host = _host(domain)
    if not host:
        return ""
    parts = host.split(".")
    core = parts[-2] if len(parts) >= 2 else host
    return core.replace("-", " ").title()


def make_source(
    url: str,
    *,
    title: Optional[str] = None,
    published_at: Optional[str] = None,
    content_hash_value: Optional[str] = None,
    source_family: Optional[str] = None,
) -> Source:
    host = _host(url)
    stype = classify_source_type(host, url)
    from .web_contracts import _now

    return Source(
        sourceId=source_id(url),
        canonicalUrl=url,
        domain=host,
        publisher=publisher_for(host),
        sourceType=stype,
        authority=authority_for(stype, is_primary_filing=stype in (SourceType.OFFICIAL_FILING, SourceType.REGULATOR)),
        retrievedAt=_now(),
        publishedAt=published_at,
        sourceFamily=source_family,
        contentHash=content_hash_value,
        title=title,
    )


# ── Entity resolution ───────────────────────────────────────────────────────────


@dataclass
class Entity:
    entityId: str
    name: str
    ticker: Optional[str] = None
    exchange: Optional[str] = None
    aliases: list[str] | None = None
    officialDomain: Optional[str] = None
    irDomain: Optional[str] = None


# Built-in seed catalog of major global companies so offline runs and fresh
# environments resolve common entities deterministically without a DB.
# Extending this is data, not code; when `jdds.db` is present, its active
# `Asset` table is also loaded read-only into the alias index.
_SEED_ENTITIES: list[Entity] = [
    Entity(entityId="e_nvidia", name="NVIDIA Corporation", ticker="NVDA", exchange="NASDAQ",
           aliases=["nvidia", "nvda", "nvidia corporation", "nvidia corp"], officialDomain="nvidia.com",
           irDomain="investor.nvidia.com"),
    Entity(entityId="e_apple", name="Apple Inc.", ticker="AAPL", exchange="NASDAQ",
           aliases=["apple", "aapl", "apple inc"], officialDomain="apple.com", irDomain="investor.apple.com"),
    Entity(entityId="e_microsoft", name="Microsoft Corporation", ticker="MSFT", exchange="NASDAQ",
           aliases=["microsoft", "msft", "microsoft corporation", "microsoft corp"], officialDomain="microsoft.com",
           irDomain="microsoft.com/en-us/investor"),
    Entity(entityId="e_amd", name="Advanced Micro Devices, Inc.", ticker="AMD", exchange="NASDAQ",
           aliases=["amd", "advanced micro devices"], officialDomain="amd.com", irDomain="ir.amd.com"),
    Entity(entityId="e_tesla", name="Tesla, Inc.", ticker="TSLA", exchange="NASDAQ",
           aliases=["tesla", "tsla", "tesla inc"], officialDomain="tesla.com", irDomain="ir.tesla.com"),
    Entity(entityId="e_alphabet", name="Alphabet Inc.", ticker="GOOGL", exchange="NASDAQ",
           aliases=["alphabet", "alphabet inc", "google", "googl", "goog"], officialDomain="abc.xyz",
           irDomain="abc.xyz/investor"),
    Entity(entityId="e_amazon", name="Amazon.com, Inc.", ticker="AMZN", exchange="NASDAQ",
           aliases=["amazon", "amazon.com", "amzn", "amazon inc"], officialDomain="amazon.com",
           irDomain="ir.aboutamazon.com"),
    Entity(entityId="e_meta", name="Meta Platforms, Inc.", ticker="META", exchange="NASDAQ",
           aliases=["meta platforms", "facebook"], officialDomain="meta.com",
           irDomain="investor.fb.com"),
    Entity(entityId="e_broadcom", name="Broadcom Inc.", ticker="AVGO", exchange="NASDAQ",
           aliases=["broadcom", "broadcom inc", "avgo"], officialDomain="broadcom.com",
           irDomain="investors.broadcom.com"),
    Entity(entityId="e_tsmc", name="Taiwan Semiconductor Manufacturing Company", ticker="TSM", exchange="NYSE",
           aliases=["tsmc", "tsm", "taiwan semiconductor"], officialDomain="tsmc.com",
           irDomain="investor.tsmc.com"),
    Entity(entityId="e_berkshire", name="Berkshire Hathaway Inc.", ticker="BRK.B", exchange="NYSE",
           aliases=["berkshire hathaway", "brk.b", "brk.a"], officialDomain="berkshirehathaway.com"),
    Entity(entityId="e_jpmorgan", name="JPMorgan Chase & Co.", ticker="JPM", exchange="NYSE",
           aliases=["jpmorgan", "jpmorgan chase", "jp morgan", "jpm"], officialDomain="jpmorganchase.com"),
    Entity(entityId="e_eli_lilly", name="Eli Lilly and Company", ticker="LLY", exchange="NYSE",
           aliases=["eli lilly", "lly"], officialDomain="lilly.com"),
    Entity(entityId="e_visa", name="Visa Inc.", ticker="V", exchange="NYSE",
           aliases=["visa inc"], officialDomain="visa.com"),
    Entity(entityId="e_mastercard", name="Mastercard Incorporated", ticker="MA", exchange="NYSE",
           aliases=["mastercard", "mastercard inc"], officialDomain="mastercard.com"),
    Entity(entityId="e_walmart", name="Walmart Inc.", ticker="WMT", exchange="NYSE",
           aliases=["walmart", "walmart inc", "wmt"], officialDomain="walmart.com"),
    Entity(entityId="e_exxon", name="Exxon Mobil Corporation", ticker="XOM", exchange="NYSE",
           aliases=["exxon", "exxon mobil", "exxonmobil", "xom"], officialDomain="exxonmobil.com"),
    Entity(entityId="e_chevron", name="Chevron Corporation", ticker="CVX", exchange="NYSE",
           aliases=["chevron", "cvx"], officialDomain="chevron.com"),
    Entity(entityId="e_jnj", name="Johnson & Johnson", ticker="JNJ", exchange="NYSE",
           aliases=["johnson & johnson", "johnson and johnson", "jnj"], officialDomain="jnj.com"),
    Entity(entityId="e_unitedhealth", name="UnitedHealth Group Incorporated", ticker="UNH", exchange="NYSE",
           aliases=["unitedhealth", "unitedhealth group", "unh"], officialDomain="unitedhealthgroup.com"),
    Entity(entityId="e_oracle", name="Oracle Corporation", ticker="ORCL", exchange="NYSE",
           aliases=["oracle", "oracle corp", "orcl"], officialDomain="oracle.com"),
    Entity(entityId="e_salesforce", name="Salesforce, Inc.", ticker="CRM", exchange="NYSE",
           aliases=["salesforce", "crm"], officialDomain="salesforce.com"),
    Entity(entityId="e_netflix", name="Netflix, Inc.", ticker="NFLX", exchange="NASDAQ",
           aliases=["netflix", "nflx"], officialDomain="netflix.com"),
    Entity(entityId="e_intel", name="Intel Corporation", ticker="INTC", exchange="NASDAQ",
           aliases=["intel", "intel corp", "intc"], officialDomain="intel.com"),
    Entity(entityId="e_qualcomm", name="QUALCOMM Incorporated", ticker="QCOM", exchange="NASDAQ",
           aliases=["qualcomm", "qcom"], officialDomain="qualcomm.com"),
    Entity(entityId="e_asml", name="ASML Holding N.V.", ticker="ASML", exchange="NASDAQ",
           aliases=["asml", "asml holding"], officialDomain="asml.com"),
    Entity(entityId="e_palantir", name="Palantir Technologies Inc.", ticker="PLTR", exchange="NASDAQ",
           aliases=["palantir", "palantir technologies", "pltr"], officialDomain="palantir.com"),
    Entity(entityId="e_snowflake", name="Snowflake Inc.", ticker="SNOW", exchange="NYSE",
           aliases=["snowflake", "snowflake inc"], officialDomain="snowflake.com"),
    Entity(entityId="e_crowdstrike", name="CrowdStrike Holdings, Inc.", ticker="CRWD", exchange="NASDAQ",
           aliases=["crowdstrike", "crwd"], officialDomain="crowdstrike.com"),
    Entity(entityId="e_uber", name="Uber Technologies, Inc.", ticker="UBER", exchange="NYSE",
           aliases=["uber", "uber technologies"], officialDomain="uber.com"),
    Entity(entityId="e_airbnb", name="Airbnb, Inc.", ticker="ABNB", exchange="NASDAQ",
           aliases=["airbnb", "abnb"], officialDomain="airbnb.com"),
    Entity(entityId="e_shopify", name="Shopify Inc.", ticker="SHOP", exchange="NYSE",
           aliases=["shopify"], officialDomain="shopify.com"),
    Entity(entityId="e_coinbase", name="Coinbase Global, Inc.", ticker="COIN", exchange="NASDAQ",
           aliases=["coinbase", "coinbase global"], officialDomain="coinbase.com"),
    Entity(entityId="e_goldman", name="The Goldman Sachs Group, Inc.", ticker="GS", exchange="NYSE",
           aliases=["goldman sachs", "goldman"], officialDomain="goldmansachs.com"),
    Entity(entityId="e_morgan_stanley", name="Morgan Stanley", ticker="MS", exchange="NYSE",
           aliases=["morgan stanley"], officialDomain="morganstanley.com"),
    Entity(entityId="e_bofa", name="Bank of America Corporation", ticker="BAC", exchange="NYSE",
           aliases=["bank of america", "bofa", "bac"], officialDomain="bankofamerica.com"),
    Entity(entityId="e_costco", name="Costco Wholesale Corporation", ticker="COST", exchange="NASDAQ",
           aliases=["costco", "costco wholesale"], officialDomain="costco.com"),
    Entity(entityId="e_home_depot", name="The Home Depot, Inc.", ticker="HD", exchange="NYSE",
           aliases=["home depot", "the home depot"], officialDomain="homedepot.com"),
    Entity(entityId="e_boeing", name="The Boeing Company", ticker="BA", exchange="NYSE",
           aliases=["boeing", "the boeing company"], officialDomain="boeing.com"),
    Entity(entityId="e_novo_nordisk", name="Novo Nordisk A/S", ticker="NVO", exchange="NYSE",
           aliases=["novo nordisk", "nvo"], officialDomain="novonordisk.com"),
    Entity(entityId="e_alibaba", name="Alibaba Group Holding Limited", ticker="BABA", exchange="NYSE",
           aliases=["alibaba", "alibaba group", "baba"], officialDomain="alibabagroup.com"),
    Entity(entityId="e_tencent", name="Tencent Holdings Limited", ticker="0700.HK", exchange="HKEX",
           aliases=["tencent", "tencent holdings", "tcehy"], officialDomain="tencent.com"),
    Entity(entityId="e_samsung", name="Samsung Electronics Co., Ltd.", ticker="005930.KS", exchange="KRX",
           aliases=["samsung", "samsung electronics"], officialDomain="samsung.com"),
]

# Ambiguous short/common words that must never be indexed as standalone aliases
# when loading external rows from `jdds.db`.
_AMBIGUOUS_ALIASES = frozenset({
    "a", "ai", "all", "am", "an", "and", "any", "are", "as", "at", "aud", "bank",
    "be", "bear", "best", "beta", "big", "bond", "box", "bull", "by", "cad",
    "call", "can", "car", "cash", "cat", "ceo", "cfo", "chf", "cny", "code",
    "core", "cost", "cpi", "data", "day", "dcf", "debt", "demo", "do", "eat",
    "eps", "esg", "etf", "eu", "eur", "ev", "ever", "fast", "fcf", "fed", "five",
    "flow", "for", "four", "free", "fun", "fund", "fy", "gain", "gap", "gas",
    "gbp", "gdp", "get", "go", "gold", "good", "grow", "has", "have", "he",
    "help", "her", "high", "his", "hold", "home", "hot", "how", "hr", "i", "ice",
    "if", "in", "inc", "info", "inr", "ipo", "ir", "is", "it", "jpy", "key",
    "life", "like", "line", "live", "loan", "long", "loss", "low", "main", "make",
    "man", "max", "may", "me", "meta", "more", "most", "move", "my", "nav",
    "net", "new", "news", "next", "nine", "no", "not", "now", "of", "oil", "ok",
    "old", "on", "one", "open", "or", "our", "out", "over", "own", "pay", "pb",
    "pc", "pe", "pkr", "plan", "play", "plus", "pmi", "post", "pr", "pro", "ps",
    "put", "q1", "q2", "q3", "q4", "qoq", "rate", "real", "red", "risk", "roa",
    "roe", "run", "safe", "same", "save", "say", "sec", "see", "sell", "set",
    "shop", "short", "show", "six", "snow", "so", "some", "star", "stay", "step",
    "stop", "sun", "take", "tax", "team", "tech", "tell", "ten", "test", "that",
    "the", "this", "time", "to", "top", "true", "tv", "two", "uk", "un", "up",
    "us", "usd", "use", "very", "view", "visa", "vp", "was", "way", "we", "well",
    "what", "when", "who", "why", "will", "win", "with", "work", "year", "yes",
    "you", "your", "yoy", "zero",
})

_ENTITY_TOKEN_RE = re.compile(r"[a-z0-9]+(?:[.&-][a-z0-9]+)*")
_SUFFIX_STRIP_RE = re.compile(
    r",?\s+\b(inc\.?|incorporated|corp\.?|corporation|co\.?|company|ltd\.?|limited|plc|n\.v\.|s\.a\.|a/s|group|holdings?)\b\.?$",
    re.IGNORECASE,
)

_ALIAS_INDEX: dict[str, str] = {}
_ENTITY_BY_ALIAS: dict[str, Entity] = {}
_ENTITY_BY_ID: dict[str, Entity] = {}
_JDDS_LOADED = False


def _normalize_alias(raw: str) -> str:
    return " ".join(_ENTITY_TOKEN_RE.findall((raw or "").lower()))


def _register_entity(entity: Entity, *, overwrite: bool = False, min_ticker_len: int = 2) -> None:
    _ENTITY_BY_ID.setdefault(entity.entityId, entity)
    candidates: list[str] = [entity.name]
    if entity.ticker and len(entity.ticker) >= min_ticker_len:
        # Avoid registering short/common English words or financial acronyms as
        # bare tickers unless explicitly listed in `entity.aliases`.
        t_norm = _normalize_alias(entity.ticker)
        if t_norm and t_norm not in _AMBIGUOUS_ALIASES:
            candidates.append(entity.ticker)
    candidates.extend(entity.aliases or [])
    for raw in candidates:
        key = _normalize_alias(raw)
        if not key or len(key) < 2:
            continue
        if key in _ENTITY_BY_ALIAS and not overwrite:
            continue
        _ENTITY_BY_ALIAS[key] = entity
        _ALIAS_INDEX[key] = entity.entityId


for _e in _SEED_ENTITIES:
    _register_entity(_e, overwrite=True)


def _find_jdds_db() -> Optional[str]:
    import os
    from pathlib import Path

    candidates = [
        os.environ.get("JDDS_DB_PATH"),
        os.path.join(os.environ["BE_DATA_DIR"], "jdds.db") if os.environ.get("BE_DATA_DIR") else None,
        str(Path(__file__).resolve().parents[3] / "jdds.db"),
    ]
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return None


def _ensure_jdds_entities() -> None:
    """Best-effort, read-only load of active non-crypto Asset rows from `jdds.db`."""
    global _JDDS_LOADED
    if _JDDS_LOADED:
        return
    _JDDS_LOADED = True
    db_path = _find_jdds_db()
    if not db_path:
        return
    from pathlib import Path
    import sqlite3

    try:
        uri = f"{Path(db_path).resolve().as_uri()}?mode=ro"
        conn = sqlite3.connect(uri, uri=True, timeout=0.5)
        try:
            rows = conn.execute(
                "SELECT a.symbol, a.name, m.exchange FROM Asset a "
                "LEFT JOIN Market m ON a.marketId = m.id "
                "WHERE a.isActive = 1 AND (m.isCrypto IS NULL OR m.isCrypto = 0) "
                "LIMIT 15000"
            ).fetchall()
        finally:
            conn.close()
    except Exception:  # noqa: BLE001 - missing/locked DB never breaks resolution
        return

    for symbol, name, exchange in rows:
        sym = str(symbol or "").strip()
        nm = str(name or "").strip()
        if not sym or not nm:
            continue
        slug = re.sub(r"[^a-z0-9]+", "_", sym.lower()).strip("_")
        if not slug:
            continue
        short_name = _SUFFIX_STRIP_RE.sub("", nm).strip()
        aliases: list[str] = [nm]
        if short_name and len(short_name) >= 5 and _normalize_alias(short_name) not in _AMBIGUOUS_ALIASES:
            aliases.append(short_name)
        entity = Entity(
            entityId=f"e_jdds_{slug}",
            name=nm,
            ticker=sym.upper(),
            exchange=(str(exchange).strip() if exchange else None),
            aliases=aliases,
        )
        _register_entity(entity, overwrite=False, min_ticker_len=3)


def resolve_entity(text: str) -> Optional[Entity]:
    """Resolve a name/ticker/alias to one canonical entity, or None.

    Deterministic: longest alias match wins so "advanced micro devices" beats
    "amd" when the fuller form is present. Uses an O(tokens) n-gram lookup over
    the built-in seed catalog plus active `jdds.db` assets when available.
    Returns None when nothing matches — canonical identity is never invented.
    """
    _ensure_jdds_entities()
    tokens = _ENTITY_TOKEN_RE.findall((text or "").strip().lower())
    if not tokens:
        return None
    best: Optional[Entity] = None
    best_len = 0
    n = len(tokens)
    for i in range(n):
        max_span = min(5, n - i)
        for span in range(max_span, 0, -1):
            phrase = " ".join(tokens[i : i + span])
            if len(phrase) <= best_len:
                break
            entity = _ENTITY_BY_ALIAS.get(phrase)
            if entity is not None:
                best = entity
                best_len = len(phrase)
                break
    return best


def entity_aliases(entity_id: str) -> list[str]:
    _ensure_jdds_entities()
    entity = _ENTITY_BY_ID.get(entity_id)
    if entity is not None:
        return [entity.name, *(entity.aliases or [])]
    return []


# ── Source ranking ───────────────────────────────────────────────────────────────

# Per research-type tier preferences (lower = better). The financial ordering
# explicitly matches the brief: SEC → regulators → filings → IR → financial data
# → reputable journalism → analyst → general web → social.
_RANK_TABLE: dict[str, tuple[SourceType, ...]] = {
    "financial": (
        SourceType.OFFICIAL_FILING, SourceType.REGULATOR, SourceType.GOVERNMENT,
        SourceType.INVESTOR_RELATIONS, SourceType.FINANCIAL_DATA, SourceType.NEWS,
        SourceType.ANALYST, SourceType.INDUSTRY, SourceType.ACADEMIC, SourceType.COMPANY,
        SourceType.WIKI, SourceType.BLOG, SourceType.FORUM, SourceType.SOCIAL, SourceType.UNKNOWN,
    ),
    "news": (
        SourceType.NEWS, SourceType.REGULATOR, SourceType.GOVERNMENT, SourceType.OFFICIAL_FILING,
        SourceType.COMPANY, SourceType.INDUSTRY, SourceType.ANALYST, SourceType.FINANCIAL_DATA,
        SourceType.WIKI, SourceType.BLOG, SourceType.FORUM, SourceType.SOCIAL, SourceType.UNKNOWN,
    ),
    "academic": (
        SourceType.ACADEMIC, SourceType.GOVERNMENT, SourceType.REGULATOR, SourceType.OFFICIAL_FILING,
        SourceType.INDUSTRY, SourceType.NEWS, SourceType.ANALYST, SourceType.WIKI, SourceType.BLOG,
        SourceType.FORUM, SourceType.SOCIAL, SourceType.UNKNOWN,
    ),
    # Learning ordering: official documentation first for an implementation goal,
    # then established courses, coherent lecture video series, repositories with
    # runnable code, academic theory, datasets, tutorials, then lower-signal web.
    # This is a RELEVANCE ordering for a learning objective, not a claim that one
    # source beats another for every goal; the ranking function weighs it.
    "learning": (
        SourceType.DOCUMENTATION, SourceType.COURSE, SourceType.VIDEO, SourceType.ACADEMIC,
        SourceType.REPOSITORY, SourceType.DATASET, SourceType.TUTORIAL, SourceType.INDUSTRY,
        SourceType.NEWS, SourceType.PODCAST, SourceType.BLOG, SourceType.WIKI, SourceType.FORUM,
        SourceType.SOCIAL, SourceType.UNKNOWN,
    ),
    "default": (
        SourceType.OFFICIAL_FILING, SourceType.GOVERNMENT, SourceType.REGULATOR, SourceType.ACADEMIC,
        SourceType.INVESTOR_RELATIONS, SourceType.COMPANY, SourceType.FINANCIAL_DATA, SourceType.NEWS,
        SourceType.INDUSTRY, SourceType.ANALYST, SourceType.WIKI, SourceType.BLOG, SourceType.FORUM,
        SourceType.SOCIAL, SourceType.UNKNOWN,
    ),
}


def _rank_position(research_type: str, source_type: SourceType) -> int:
    table = _RANK_TABLE.get(research_type, _RANK_TABLE["default"])
    try:
        return table.index(source_type)
    except ValueError:
        return len(table)


def rank_source(
    source: Source,
    *,
    research_type: str = "default",
    relevance: float = 0.0,
    published_at: Optional[str] = None,
    as_of: Optional[str] = None,
) -> dict[str, Any]:
    """Score a source for a research type. Explainable components, no fake precision.

    Returns a dict with component scores and a final `score` in [0, 1]. The score
    is an INTERNAL ordering signal; user-facing output never claims scientific
    precision from it.
    """
    components: dict[str, float] = {}
    table = _RANK_TABLE.get(research_type, _RANK_TABLE["default"])
    size = max(1, len(table))
    components["authority"] = 1.0 - (_rank_position(research_type, source.sourceType) / size)
    components["primary"] = 1.0 if source.authority == Authority.PRIMARY else (0.5 if source.authority == Authority.SECONDARY else 0.0)
    components["relevance"] = max(0.0, min(1.0, relevance))

    # Freshness: newer is better; unknown publication is neutral (0.5), never a
    # fabricated recency. Point-in-time cutoff is a hard filter upstream.
    pub = published_at or source.publishedAt
    components["freshness"] = _freshness_score(pub, as_of=as_of)

    # A source whose content hash exists was actually retrieved.
    components["completeness"] = 1.0 if source.contentHash else 0.4

    weights = {"authority": 0.35, "primary": 0.20, "relevance": 0.20, "freshness": 0.15, "completeness": 0.10}
    score = sum(weights[k] * components[k] for k in weights)
    return {"score": round(score, 4), "components": {k: round(v, 4) for k, v in components.items()}, "researchType": research_type}


def _freshness_score(published_at: Optional[str], *, as_of: Optional[str] = None) -> float:
    if not published_at:
        return 0.5
    from datetime import datetime, timezone

    try:
        text = str(published_at).replace("Z", "+00:00")
        pub = datetime.fromisoformat(text)
        if pub.tzinfo is None:
            pub = pub.replace(tzinfo=timezone.utc)
    except ValueError:
        return 0.5
    now = datetime.now(timezone.utc)
    age_days = max(0.0, (now - pub).total_seconds() / 86400.0)
    if age_days <= 1:
        return 1.0
    if age_days <= 7:
        return 0.9
    if age_days <= 30:
        return 0.75
    if age_days <= 365:
        return 0.5
    return 0.25


# ── News deduplication ───────────────────────────────────────────────────────────


@dataclass
class SourceFamily:
    familyId: str
    canonicalTitle: str
    memberUrls: list[str]
    publisher: Optional[str] = None


def _title_fingerprint(title: str) -> str:
    """Normalized title fingerprint for duplicate detection."""
    tokens = re.findall(r"[a-z0-9]{3,}", (title or "").lower())
    stop = {"the", "and", "for", "with", "from", "that", "this", "into", "over", "amid", "says", "said", "will", "after", "new"}
    keep = [t for t in tokens if t not in stop]
    return " ".join(sorted(keep[:12]))


def dedupe_news(items: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[SourceFamily]]:
    """Group syndicated/duplicate news so copies are not independent sources.

    Two articles are the same story when their normalized title fingerprints match
    OR their fetched content hashes match. The FIRST occurrence is canonical; every
    later copy is attached to the same `SourceFamily` and marked `syndicated=True`.
    """
    families: dict[str, SourceFamily] = {}
    out: list[dict[str, Any]] = []
    for item in items:
        title = str(item.get("title") or "")
        content = str(item.get("text") or item.get("contentHash") or "")
        fingerprint = _title_fingerprint(title)
        hash_key = content_hash(content) if content else ""
        key = fingerprint or hash_key
        if key and key in families:
            family = families[key]
            family.memberUrls.append(str(item.get("url") or ""))
            out.append({**item, "syndicated": True, "familyId": family.familyId})
            continue
        # Also merge when the content hash matches an existing family.
        if hash_key:
            for fam_key, fam in families.items():
                if fam_key == hash_key:
                    fam.memberUrls.append(str(item.get("url") or ""))
                    out.append({**item, "syndicated": True, "familyId": fam.familyId})
                    key = None
                    break
        if key is None:
            continue
        family_id = "fam_" + re.sub(r"[^a-z0-9]", "", key)[:16]
        families[key] = SourceFamily(familyId=family_id, canonicalTitle=title, memberUrls=[str(item.get("url") or "")])
        out.append({**item, "syndicated": False, "familyId": family_id})
    return out, list(families.values())


__all__ = [
    "Entity",
    "classify_source_type",
    "publisher_for",
    "make_source",
    "resolve_entity",
    "entity_aliases",
    "rank_source",
    "SourceFamily",
    "dedupe_news",
]
