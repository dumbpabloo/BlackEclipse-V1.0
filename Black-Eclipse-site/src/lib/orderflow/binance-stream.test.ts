import { describe, expect, it } from 'vitest';
import { binanceCombinedStreamUrl, handleBinanceMessage } from './binance-stream';
import type { DepthSnapshotInput, TradeTickInput } from './normalize';

describe('Binance stream framing', () => {
  it('builds trade + depth streams for every symbol', () => {
    const url = binanceCombinedStreamUrl(['BTCUSDT', 'ethusdt']);
    expect(url).toContain('btcusdt@aggTrade');
    expect(url).toContain('btcusdt@depth20@100ms');
    expect(url).toContain('ethusdt@aggTrade');
  });

  it('routes an aggTrade frame and a depth frame into their buffers', () => {
    const trades: TradeTickInput[] = [];
    const depth: DepthSnapshotInput[] = [];
    handleBinanceMessage(
      JSON.stringify({
        stream: 'btcusdt@aggTrade',
        data: { e: 'aggTrade', s: 'BTCUSDT', p: '100', q: '2', T: 1700000000000, m: false, a: 9 },
      }),
      trades,
      depth
    );
    handleBinanceMessage(
      JSON.stringify({
        stream: 'btcusdt@depth20@100ms',
        data: { s: 'BTCUSDT', bids: [['99', '1']], asks: [['101', '1']] },
      }),
      trades,
      depth
    );
    expect(trades).toHaveLength(1);
    expect(trades[0]).toMatchObject({ symbol: 'BTCUSDT', price: 100, qty: 2, side: 'buy' });
    expect(depth).toHaveLength(1);
    expect(depth[0].bids).toEqual([[99, 1]]);
  });

  it('ignores malformed frames without throwing', () => {
    const trades: TradeTickInput[] = [];
    const depth: DepthSnapshotInput[] = [];
    expect(() => handleBinanceMessage('{oops', trades, depth)).not.toThrow();
    handleBinanceMessage('{"foo":1}', trades, depth);
    expect(trades).toEqual([]);
    expect(depth).toEqual([]);
  });
});
