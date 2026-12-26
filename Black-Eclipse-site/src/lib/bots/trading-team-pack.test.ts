import { describe, expect, it } from 'vitest';
import { TRADING_TEAM_GROUP_NAME, tradingTeamPack } from './trading-team-pack';

describe('trading team starter pack', () => {
  it('defines nine uniquely named seats covering the full desk', () => {
    const pack = tradingTeamPack();
    expect(pack).toHaveLength(9);
    expect(new Set(pack.map((b) => b.name)).size).toBe(9);
    expect(new Set(pack.map((b) => b.key)).size).toBe(9);
    expect(TRADING_TEAM_GROUP_NAME).toBe('Trading Team');
    expect(pack.map((b) => b.key)).toEqual([
      'setup-scout',
      'research-analyst',
      'risk-manager',
      'position-sizer',
      'execution-coordinator',
      'profit-manager',
      'performance-auditor',
      'rsl-engineer',
      'daily-digest',
    ]);
  });

  it('every spec has real, non-fabricating instructions', () => {
    for (const spec of tradingTeamPack()) {
      expect(spec.name.trim()).not.toBe('');
      expect(spec.description.trim()).not.toBe('');
      expect(spec.objective.trim().length).toBeGreaterThan(120);
      expect(spec.objective).toContain('UNAVAILABLE');
      expect(spec.archetypeId.trim()).not.toBe('');
    }
  });

  it('event-driven seats wake on an upstream seat that appears earlier in the pack', () => {
    const pack = tradingTeamPack();
    const indexByKey = new Map(pack.map((spec, index) => [spec.key, index]));
    const eventSeats = pack.filter((spec) => spec.after);
    expect(eventSeats.map((spec) => spec.key)).toEqual([
      'research-analyst',
      'risk-manager',
      'position-sizer',
      'execution-coordinator',
    ]);
    for (const spec of eventSeats) {
      const upstream = indexByKey.get(spec.after!);
      expect(upstream, `${spec.key} upstream`).toBeDefined();
      expect(upstream!).toBeLessThan(indexByKey.get(spec.key)!);
      // An event seat has no competing cron schedule.
      expect(spec.cron).toBeUndefined();
    }
  });

  it('scheduled seats use five-field cron expressions and no event trigger', () => {
    const scheduled = tradingTeamPack().filter((spec) => !spec.after);
    expect(scheduled.map((spec) => spec.key)).toEqual([
      'setup-scout',
      'profit-manager',
      'performance-auditor',
      'rsl-engineer',
      'daily-digest',
    ]);
    for (const spec of scheduled) {
      expect(spec.cron, spec.key).toBeDefined();
      expect(spec.cron!.trim().split(/\s+/)).toHaveLength(5);
    }
  });

  it('only the execution coordinator may propose orders and no seat may submit', () => {
    const pack = tradingTeamPack();
    const proposer = pack.find((spec) => spec.key === 'execution-coordinator')!;
    expect(proposer.objective).toContain('order_preview');
    expect(proposer.objective).toContain('NEVER call order_submit');
    for (const spec of pack) {
      // No seat instructs a submit; any mention is an explicit prohibition.
      if (spec.objective.includes('order_submit')) {
        expect(spec.objective).toMatch(/never|NEVER/i);
      }
    }
  });
});
