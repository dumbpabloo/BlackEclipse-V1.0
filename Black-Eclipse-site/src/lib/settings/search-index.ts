// ── Setting-Level Search Index ─────────────────────────────────────────────
// Enables T3Code / VS Code style search: typing a query matches individual
// settings (not just top-level rail labels) and jumps directly to the right
// section, sub-tab, and control.

import type { SettingsNavId } from "./nav-config";
import type { SettingsScope } from "@/lib/settings/types";

export interface SettingsSearchEntry {
  id: string;
  title: string;
  description: string;
  section: SettingsNavId;
  tab?: string;
  scope: SettingsScope;
  keywords: readonly string[];
}

export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchEntry[] = [
  // General
  { id: "general.market", title: "Default market", description: "Initial market region for dashboards", section: "general", scope: "workspace", keywords: ["market", "region", "country", "us", "startup", "default"] },
  { id: "general.currency", title: "Display currency", description: "Currency used for portfolio totals and analytics", section: "general", scope: "device", keywords: ["currency", "usd", "eur", "gbp", "money", "display"] },
  { id: "general.timezone", title: "Display timezone", description: "Timezone used for timestamps across the app", section: "general", scope: "device", keywords: ["timezone", "time", "clock", "utc", "local", "date"] },
  { id: "general.window-glass", title: "Glass window", description: "Translucent acrylic window over desktop", section: "general", scope: "device", keywords: ["glass", "acrylic", "translucent", "window", "blur", "desktop"] },
  { id: "general.taskbar", title: "Taskbar activity", description: "Badge count and progress bar in taskbar", section: "general", scope: "device", keywords: ["taskbar", "badge", "unread", "progress", "windows"] },
  { id: "general.fast-launch", title: "Fast launch", description: "Keep Eclipse running in tray on close", section: "general", scope: "device", keywords: ["fast launch", "tray", "background", "warm", "startup"] },
  { id: "general.autostart", title: "Start with Windows", description: "Launch Eclipse minimized on sign-in", section: "general", scope: "device", keywords: ["autostart", "boot", "windows", "login", "startup"] },
  { id: "general.refresh", title: "Live refresh interval", description: "How often dashboards re-fetch prices", section: "general", scope: "workspace", keywords: ["refresh", "polling", "interval", "seconds", "live", "prices"] },
  { id: "general.setup", title: "Run setup again", description: "Reopen first-run onboarding questions", section: "general", scope: "workspace", keywords: ["setup", "onboarding", "wizard", "first run"] },
  { id: "general.confirm-destructive", title: "Confirm before clearing data", description: "Prompt before deleting local chats or portfolio", section: "general", scope: "device", keywords: ["confirm", "delete", "safety", "clear", "destructive"] },

  // Appearance
  { id: "appearance.theme", title: "Theme & presets", description: "Colors, branding, logo, and typography", section: "appearance", tab: "theme", scope: "device", keywords: ["theme", "preset", "color", "primary", "accent", "font", "typography", "branding", "logo", "dark", "light"] },
  { id: "appearance.glass", title: "Glass & surfaces", description: "Card blur, opacity, tint, and sidebar glass", section: "appearance", tab: "glass", scope: "device", keywords: ["glass", "blur", "opacity", "surface", "tint", "sidebar", "radius", "density", "shadow"] },
  { id: "appearance.aurora", title: "Aurora glow", description: "Ambient sentiment background glow", section: "appearance", tab: "aurora", scope: "device", keywords: ["aurora", "glow", "ambient", "background", "motion"] },
  { id: "appearance.charts", title: "Chart palette", description: "Candles, bullish/bearish, and series colors", section: "appearance", tab: "charts", scope: "device", keywords: ["chart", "candles", "palette", "bullish", "bearish", "series"] },
  { id: "appearance.chatbot", title: "Eclipse Agent page", description: "Backdrop wallpaper, wordmark, and chat font", section: "appearance", tab: "chatbot", scope: "device", keywords: ["wallpaper", "backdrop", "wordmark", "chat font", "agent page", "chatbot"] },
  { id: "appearance.access", title: "Language & accessibility", description: "Locale, reduced motion, contrast, and text size", section: "appearance", tab: "access", scope: "device", keywords: ["language", "locale", "i18n", "translate", "accessibility", "a11y", "contrast", "motion", "rtl", "text size"] },

  // Audio & Voice
  { id: "audio.sound", title: "UI sounds", description: "Volume, voice packs, mute, and custom cues", section: "audio", tab: "sound", scope: "device", keywords: ["sound", "audio", "volume", "click", "tick", "mute", "pack", "chime", "cue", "notification sound"] },
  { id: "audio.voice", title: "Voice & dictation", description: "Text-to-speech read aloud and Whisper mic input", section: "audio", tab: "voice", scope: "device", keywords: ["voice", "tts", "read aloud", "speak", "dictation", "mic", "microphone", "whisper", "transcribe"] },

  // Navigation
  { id: "sidebar.modes", title: "Workspace modes", description: "Enable or disable Agentic, Bots, Graph, Terminal", section: "sidebar", scope: "device", keywords: ["sidebar", "mode", "modes", "navigation", "menu", "agentic", "bots", "graph", "terminal"] },
  { id: "sidebar.shortcuts", title: "Order & F-key shortcuts", description: "Reorder nav items and assign keyboard shortcuts", section: "sidebar", scope: "device", keywords: ["shortcut", "shortcuts", "hotkey", "f-key", "reorder", "drag", "menu"] },

  // AI & Models
  { id: "ai.provider", title: "Model provider & API key", description: "OpenAI, Anthropic, Google, Ollama, Groq, custom", section: "ai", scope: "workspace", keywords: ["ai", "llm", "provider", "api key", "openai", "anthropic", "claude", "gemini", "ollama", "lmstudio", "groq", "deepseek", "openrouter", "model", "base url"] },
  { id: "ai.privacy", title: "Local-only privacy mode", description: "Block cloud models and keep inference local", section: "ai", scope: "workspace", keywords: ["privacy", "local", "offline", "cloud", "blocked", "private"] },
  { id: "ai.advanced", title: "Sampling & context window", description: "Temperature, max tokens, reasoning effort, coding model", section: "ai", scope: "workspace", keywords: ["temperature", "tokens", "context window", "reasoning", "effort", "coding model", "responses api"] },

  // Persona & Agents
  { id: "persona.editor", title: "Persona instructions", description: "Tone, formatting, and style overlays", section: "persona", tab: "persona", scope: "workspace", keywords: ["persona", "tone", "style", "system prompt", "instructions", "personality"] },
  { id: "persona.agents", title: "Agent presets", description: "Custom Graph Studio agent prompts and tool allowlists", section: "persona", tab: "agents", scope: "workspace", keywords: ["agent", "agents", "preset", "workflow", "graph", "tools"] },

  // MCP & Connections
  { id: "mcp.servers", title: "MCP servers", description: "Local stdio and remote MCP tool connections", section: "mcp", tab: "mcp", scope: "workspace", keywords: ["mcp", "server", "tools", "stdio", "oauth", "plugin", "extension"] },
  { id: "mcp.connections", title: "Remote connections", description: "Telegram, Discord, Slack, WhatsApp, and email", section: "mcp", tab: "connections", scope: "workspace", keywords: ["connections", "telegram", "discord", "slack", "whatsapp", "email", "webhook", "remote"] },

  // Analytics
  { id: "analytics.usage", title: "Token usage & runs", description: "Cost, spend, steps, and model metrics", section: "analytics", scope: "workspace", keywords: ["analytics", "tokens", "usage", "cost", "spend", "runs", "metrics"] },

  // Market Data
  { id: "market.coverage", title: "Markets & exchanges", description: "Choose which JDDS markets appear across Eclipse", section: "market", tab: "coverage", scope: "workspace", keywords: ["market", "markets", "exchange", "stocks", "crypto", "coverage", "jdds"] },
  { id: "market.providers", title: "Market data providers", description: "Polygon, Finnhub, Alpha Vantage, and gateway", section: "market", tab: "providers", scope: "workspace", keywords: ["polygon", "finnhub", "alpha vantage", "provider", "gateway", "prices", "fundamentals"] },
  { id: "market.routing", title: "Price-source routing & search", description: "Fallback chain and web retrieval settings", section: "market", tab: "routing", scope: "workspace", keywords: ["routing", "priority", "fallback", "scraper", "search", "retrieval"] },
  { id: "market.sources", title: "Custom data sources", description: "Custom REST connectors and datasets", section: "market", tab: "sources", scope: "workspace", keywords: ["custom", "rest", "connector", "dataset", "source"] },
  { id: "market.orderflow", title: "Charts & orderflow feeds", description: "Live crypto venues, Deribit, CBOE, Coinbase L3", section: "market", tab: "orderflow", scope: "workspace", keywords: ["orderflow", "deribit", "cboe", "coinbase", "ohlcv", "options", "charts"] },

  // Investor Eye
  { id: "investor-eye.overview", title: "Investor Eye feature map", description: "Which provider powers each world-state capability", section: "investor-eye", tab: "overview", scope: "workspace", keywords: ["investor eye", "world state", "map", "geopolitics", "feature map"] },
  { id: "investor-eye.sources", title: "Event sources", description: "GDELT, USGS, and FIRMS keyless feeds", section: "investor-eye", tab: "sources", scope: "workspace", keywords: ["gdelt", "usgs", "firms", "events", "sources"] },
  { id: "investor-eye.maritime", title: "Maritime AIS vessels", description: "AISStream live vessel positions key", section: "investor-eye", tab: "maritime", scope: "workspace", keywords: ["maritime", "ais", "aisstream", "vessel", "ship"] },

  // Economics
  { id: "economics.providers", title: "Macro & calendar providers", description: "FRED, BEA, BLS, and economic indicators", section: "economics", scope: "workspace", keywords: ["economics", "macro", "fred", "bea", "bls", "calendar", "inflation", "yield"] },

  // News
  { id: "news.reading", title: "News card layout", description: "Columns, density, and summaries", section: "news", tab: "reading", scope: "device", keywords: ["news", "cards", "layout", "columns", "density", "reading"] },
  { id: "news.alerts", title: "News alerts & pop-ups", description: "Breaking, watchlist, desktop, and toast notifications", section: "news", tab: "alerts", scope: "device", keywords: ["news alert", "popup", "pop-up", "toast", "breaking", "high impact"] },
  { id: "news.feeds", title: "RSS feeds", description: "Add, toggle, or remove RSS headline feeds", section: "news", tab: "feeds", scope: "workspace", keywords: ["rss", "feed", "feeds", "headlines"] },
  { id: "news.providers", title: "News API providers", description: "Sentiment and news data keys", section: "news", tab: "providers", scope: "workspace", keywords: ["news provider", "sentiment", "finnhub"] },

  // Security & Risk
  { id: "security.approvals", title: "Security & approvals", description: "Permissions, capabilities, and audit chain", section: "security", tab: "security", scope: "workspace", keywords: ["security", "approvals", "permissions", "capabilities", "audit", "policy", "sandbox"] },
  { id: "security.guardrails", title: "Money guardrails", description: "Scam, coercion, crisis pause, and spend limits", section: "security", tab: "guardrails", scope: "workspace", keywords: ["money", "guardrails", "scam", "coercion", "crisis", "spend", "limit", "withdraw"] },
  { id: "security.risk", title: "Risk & AI disclosure", description: "Not financial advice acknowledgment and limits", section: "security", tab: "risk", scope: "workspace", keywords: ["risk", "disclaimer", "advice", "legal", "acknowledgment"] },

  // Broker & Trading
  { id: "trading.broker", title: "Broker connection", description: "MT4/MT5, crypto exchanges, live/demo execution", section: "trading", scope: "workspace", keywords: ["trading", "broker", "mt4", "mt5", "metatrader", "forex", "orders", "live", "demo", "kill"] },

  // Alerts
  { id: "alerts.channels", title: "Alert channels", description: "Email, webhook, Telegram, Discord, Slack alerts", section: "alerts", scope: "workspace", keywords: ["alerts", "notifications", "channels", "webhook", "email", "telegram", "discord"] },

  // System & Data
  { id: "system.health", title: "System health", description: "JDDS database, AI model, and runtime status", section: "system", tab: "health", scope: "workspace", keywords: ["system", "health", "database", "jdds", "status", "diagnostics"] },
  { id: "system.local", title: "Local data storage", description: "Clear chats, watchlist, portfolio, or reset all", section: "system", tab: "local", scope: "device", keywords: ["data", "storage", "clear", "reset", "chats", "watchlist", "portfolio", "cache"] },
  { id: "system.components", title: "Optional components", description: "Install or manage feature packs", section: "system", tab: "components", scope: "workspace", keywords: ["components", "feature packs", "optional", "install"] },
  { id: "system.danger", title: "Reset & removal", description: "Full reset and uninstall danger zone", section: "system", tab: "danger", scope: "workspace", keywords: ["danger", "uninstall", "reset", "remove"] },
  { id: "system.git", title: "Git", description: "Review diff, stage, commit, and push", section: "system", tab: "git", scope: "workspace", keywords: ["git", "commit", "push", "diff", "branch", "repo"] },
  { id: "system.updates", title: "Eclipse updates", description: "Check, download, and install signed releases", section: "system", tab: "updates", scope: "workspace", keywords: ["update", "updates", "upgrade", "version", "release", "channel", "changelog"] },
];

export function searchSettings(query: string): SettingsSearchEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const terms = needle.split(/\s+/).filter(Boolean);
  return SETTINGS_SEARCH_INDEX.filter((entry) => {
    const hay = [entry.title, entry.description, ...entry.keywords].join(" ").toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}
