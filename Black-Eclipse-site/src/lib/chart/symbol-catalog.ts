// ── Symbol search catalog ────────────────────────────────────────────────────
// A local, always-available fallback for the chart's symbol picker. JDDS covers
// the equity universe, but a fresh install can be thin and crypto pairs are not
// stored there at all; TradingView-class search still has to answer "BTC", "ETH"
// or "AAPL" instantly. These rows are names/markets, never prices.

export interface CatalogSuggestion {
  symbol: string;
  name: string;
  marketId: string;
  currency?: string;
}

const CRYPTO: CatalogSuggestion[] = [
  { symbol: 'BTCUSDT', name: 'Bitcoin / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'BTCUSDC', name: 'Bitcoin / USDC', marketId: 'CRYPTO', currency: 'USDC' },
  { symbol: 'BTCFDUSD', name: 'Bitcoin / FDUSD', marketId: 'CRYPTO', currency: 'FDUSD' },
  { symbol: 'WBTCUSDT', name: 'Wrapped Bitcoin / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'ETHUSDT', name: 'Ethereum / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'ETHUSDC', name: 'Ethereum / USDC', marketId: 'CRYPTO', currency: 'USDC' },
  { symbol: 'SOLUSDT', name: 'Solana / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'SOLUSDC', name: 'Solana / USDC', marketId: 'CRYPTO', currency: 'USDC' },
  { symbol: 'BNBUSDT', name: 'BNB / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'BNBUSDC', name: 'BNB / USDC', marketId: 'CRYPTO', currency: 'USDC' },
  { symbol: 'XRPUSDT', name: 'XRP / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'DOGEUSDT', name: 'Dogecoin / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'ADAUSDT', name: 'Cardano / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'AVAXUSDT', name: 'Avalanche / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'LINKUSDT', name: 'Chainlink / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'DOTUSDT', name: 'Polkadot / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'LTCUSDT', name: 'Litecoin / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'BCHUSDT', name: 'Bitcoin Cash / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'TRXUSDT', name: 'TRON / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'TONUSDT', name: 'Toncoin / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'SHIBUSDT', name: 'Shiba Inu / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'PEPEUSDT', name: 'Pepe / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'SUIUSDT', name: 'Sui / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'NEARUSDT', name: 'NEAR Protocol / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'APTUSDT', name: 'Aptos / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'ARBUSDT', name: 'Arbitrum / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'OPUSDT', name: 'Optimism / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'ATOMUSDT', name: 'Cosmos / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'FILUSDT', name: 'Filecoin / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'INJUSDT', name: 'Injective / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'SEIUSDT', name: 'Sei / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'TIAUSDT', name: 'Celestia / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'AAVEUSDT', name: 'Aave / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'UNIUSDT', name: 'Uniswap / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'ETCUSDT', name: 'Ethereum Classic / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'XLMUSDT', name: 'Stellar / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'HBARUSDT', name: 'Hedera / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'VETUSDT', name: 'VeChain / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'ALGOUSDT', name: 'Algorand / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'RENDERUSDT', name: 'Render / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
  { symbol: 'FETUSDT', name: 'Artificial Superintelligence / TetherUS', marketId: 'CRYPTO', currency: 'USDT' },
];

const EQUITIES: CatalogSuggestion[] = [
  { symbol: 'AAPL', name: 'Apple Inc.', marketId: 'US' },
  { symbol: 'MSFT', name: 'Microsoft Corporation', marketId: 'US' },
  { symbol: 'NVDA', name: 'NVIDIA Corporation', marketId: 'US' },
  { symbol: 'TSLA', name: 'Tesla, Inc.', marketId: 'US' },
  { symbol: 'AMZN', name: 'Amazon.com, Inc.', marketId: 'US' },
  { symbol: 'GOOGL', name: 'Alphabet Inc. Class A', marketId: 'US' },
  { symbol: 'META', name: 'Meta Platforms, Inc.', marketId: 'US' },
  { symbol: 'AMD', name: 'Advanced Micro Devices', marketId: 'US' },
  { symbol: 'NFLX', name: 'Netflix, Inc.', marketId: 'US' },
  { symbol: 'JPM', name: 'JPMorgan Chase & Co.', marketId: 'US' },
  { symbol: 'V', name: 'Visa Inc.', marketId: 'US' },
  { symbol: 'MA', name: 'Mastercard Incorporated', marketId: 'US' },
  { symbol: 'COST', name: 'Costco Wholesale Corporation', marketId: 'US' },
  { symbol: 'AVGO', name: 'Broadcom Inc.', marketId: 'US' },
  { symbol: 'LLY', name: 'Eli Lilly and Company', marketId: 'US' },
  { symbol: 'UNH', name: 'UnitedHealth Group', marketId: 'US' },
  { symbol: 'XOM', name: 'Exxon Mobil Corporation', marketId: 'US' },
  { symbol: 'JNJ', name: 'Johnson & Johnson', marketId: 'US' },
  { symbol: 'WMT', name: 'Walmart Inc.', marketId: 'US' },
  { symbol: 'PG', name: 'Procter & Gamble', marketId: 'US' },
  { symbol: 'SPY', name: 'SPDR S&P 500 ETF Trust', marketId: 'US' },
  { symbol: 'QQQ', name: 'Invesco QQQ Trust', marketId: 'US' },
  { symbol: 'IWM', name: 'iShares Russell 2000 ETF', marketId: 'US' },
  { symbol: 'GLD', name: 'SPDR Gold Shares', marketId: 'US' },
  { symbol: 'RELIANCE', name: 'Reliance Industries', marketId: 'IN' },
  { symbol: 'TCS', name: 'Tata Consultancy Services', marketId: 'IN' },
  { symbol: 'INFY', name: 'Infosys Limited', marketId: 'IN' },
  { symbol: 'OGDC', name: 'Oil & Gas Development Company', marketId: 'PK' },
  { symbol: 'SHEL', name: 'Shell plc', marketId: 'UK' },
  { symbol: 'SAP', name: 'SAP SE', marketId: 'DE' },
  { symbol: 'ASML', name: 'ASML Holding N.V.', marketId: 'NL' },
  { symbol: 'SHOP', name: 'Shopify Inc.', marketId: 'CA' },
];

const ALL = [...CRYPTO, ...EQUITIES];

/** Case-insensitive local matches: exact ticker, ticker prefix, then name. */
export function searchLocalCatalog(query: string, limit = 12): CatalogSuggestion[] {
  const q = query.trim().toUpperCase();
  if (!q) return [];
  const scored: Array<{ row: CatalogSuggestion; rank: number }> = [];
  for (const row of ALL) {
    const symbol = row.symbol.toUpperCase();
    const base = symbol.replace(/(USDT|USDC|USD)$/, '');
    if (symbol === q || base === q) scored.push({ row, rank: 0 });
    else if (symbol.startsWith(q) || base.startsWith(q)) scored.push({ row, rank: 1 });
    else if (row.name.toUpperCase().includes(q)) scored.push({ row, rank: 2 });
  }
  return scored
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map((entry) => entry.row);
}

/** The popular list a fresh search box shows before typing. */
export function popularSymbols(limit = 10): CatalogSuggestion[] {
  const picks = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'AAPL', 'NVDA', 'TSLA', 'MSFT', 'SPY', 'QQQ', 'AMZN'];
  return picks
    .map((symbol) => ALL.find((row) => row.symbol === symbol))
    .filter((row): row is CatalogSuggestion => Boolean(row))
    .slice(0, limit);
}
