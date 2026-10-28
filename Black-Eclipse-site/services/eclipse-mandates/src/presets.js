export const PRESETS = {
  conservative: {
    maxPositionPct: 5,
    maxDrawdownBps: 500,
    perTradeCap: 10_000,
    dailyCap: 25_000,
    weeklyCap: 100_000,
    maxLeverageBps: 10_000,
    minCashBuffer: 50_000,
    stopLossBps: 300,
    maxSpreadBps: 50,
    maxSlippageBps: 50,
  },
  balanced: {
    maxPositionPct: 15,
    maxDrawdownBps: 1_000,
    perTradeCap: 50_000,
    dailyCap: 150_000,
    weeklyCap: 500_000,
    maxLeverageBps: 20_000,
    minCashBuffer: 20_000,
    stopLossBps: 800,
    maxSpreadBps: 100,
    maxSlippageBps: 100,
  },
  aggressive: {
    maxPositionPct: 30,
    maxDrawdownBps: 2_000,
    perTradeCap: 200_000,
    dailyCap: 600_000,
    weeklyCap: 2_000_000,
    maxLeverageBps: 30_000,
    minCashBuffer: 10_000,
    stopLossBps: 1_500,
    maxSpreadBps: 200,
    maxSlippageBps: 200,
  },
};

export const AUTOMATION_LEVELS = ['propose_only', 'confirm_then_execute', 'autonomous'];

export const MANDATE_STATUSES = ['draft', 'active', 'paused', 'halted', 'revoked'];

export const PROPOSAL_OPEN_STATUSES = ['pending', 'approved'];
