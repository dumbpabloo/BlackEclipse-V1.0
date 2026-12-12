export type FlowSide = 'BULL' | 'BEAR' | 'FLAT';
export type CheckState = 'BULL' | 'BEAR' | 'NEUTRAL';
export type OrderFlowSortMode = 'MAX_GAINS' | 'SETUP_SCORE' | 'FLOW_SCORE';
export type OrderFlowSideFilter = 'ALL' | 'BULL' | 'BEAR';
export type OrderBlockStatus = 'IN_ZONE' | 'UNTESTED' | 'RETESTED_HELD' | 'MITIGATED';
export type OrderFlowDataSource = 'INTRADAY_5M' | 'INTRADAY_15M' | 'JDDS_DAILY' | 'UNAVAILABLE';

export interface FlowCandle {
  /** Unix timestamp in seconds */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface VolumeProfileBin {
  price: number;
  low: number;
  high: number;
  volume: number;
  buyVolume: number;
  sellVolume: number;
  isPoc: boolean;
  inValueArea: boolean;
}

export interface TapeFlowStats {
  vwap: number;
  poc: number;
  vah: number;
  val: number;
  cvd: number;
  buyPct: number | null;
  volume: number;
  bars: number;
  atr: number;
  atrPct: number;
  profile: VolumeProfileBin[];
}

export interface ConfluenceCheck {
  key: 'vwap' | 'poc' | 'buy_pct' | 'cvd' | 'imb' | 'flow';
  label: string;
  state: CheckState;
  dir: -1 | 0 | 1;
}

export interface ConfluenceResult {
  bull: number;
  bear: number;
  neutral: number;
  n: number;
  agree: number;
  score: number;
  side: FlowSide;
  imb: number | null;
  checks: ConfluenceCheck[];
  /** Signed notional CVD (cvd * ltp) */
  notionalFlow: number;
}

export interface OrderBlock {
  bull: boolean;
  side: 'BULL' | 'BEAR';
  action: 'BUY' | 'SELL';
  index: number;
  t: number;
  top: number;
  bot: number;
  mid: number;
  vol: number;
  /** Impulse strength in multiples of trailing ATR */
  str: number;
  mit: boolean;
  invalidated: boolean;
  breakIdx: number;
  status: OrderBlockStatus;
  distPct: number;
  quality: number;
  qualityNotes: string[];
  zoneAtr: number | null;
  refStop: number;
}

export interface RawFlowStock {
  symbol: string;
  name: string;
  sector: string;
  ltp: number;
  chgPct: number;
  volume: number;
  vwap: number | null;
  poc: number | null;
  vah: number | null;
  val: number | null;
  cvd: number | null;
  buyPct: number | null;
  imb?: number | null;
  atr: number | null;
  atrPct: number | null;
  profile: VolumeProfileBin[];
  /** Intraday % change path from session open (for the Money Flow Funnel) */
  pctPath?: number[];
  orderBlocks: OrderBlock[];
  actionableOb: OrderBlock | null;
  dataSource: OrderFlowDataSource;
}

export interface RankedFlowStock extends RawFlowStock {
  confluence: ConfluenceResult;
  side: FlowSide;
  agree: number;
  strengthScore: number;
  setupScore: number;
  chgRank: number;
  tag: string;
}

export interface OrderFlowSnapshot {
  market: string;
  currency: string;
  interval: string;
  updatedAt: string;
  universeCount: number;
  analyzedCount: number;
  sectors: string[];
  rankedStocks: RankedFlowStock[];
  topBull: RankedFlowStock[];
  topBear: RankedFlowStock[];
  summary: {
    bullCount: number;
    bearCount: number;
    flatCount: number;
    strongConfluenceCount: number;
    inZoneCount: number;
    activeObCount: number;
  };
  dataSourceBreakdown: Record<OrderFlowDataSource, number>;
}
