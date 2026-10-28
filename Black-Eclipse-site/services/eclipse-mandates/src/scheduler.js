export function startScheduler(
  service,
  {
    intervalMs = 15_000,
    planner = null,
    staleExecutionMs = 300_000,
    pruneIntervalMs = 0,
    pruneOptions = {},
    onTick = null,
  } = {},
) {
  let running = false;
  let lastPrune = 0;
  const tick = async () => {
    if (running) return null;
    running = true;
    try {
      const expired = service.expireStale();
      const reconciliation = await service.reconcileStale({ olderThanMs: staleExecutionMs });
      const reconciled = reconciliation.reconciled;
      const pending = reconciliation.pending;
      let pruned = 0;
      if (pruneIntervalMs > 0 && Date.now() - lastPrune >= pruneIntervalMs) {
        const removed = service.prune(pruneOptions);
        pruned = removed.prices + removed.idempotency + removed.events;
        lastPrune = Date.now();
      }
      const planned = [];
      const errors = [];
      if (planner) {
        for (const mandate of service.listMandates({ status: 'active' })) {
          try {
            const plan = await planner(mandate, { service });
            if (!plan) continue;
            const result = await service.runAutopilot({ ...plan, mandateId: mandate.id });
            planned.push({ mandateId: mandate.id, proposalId: result.proposal.id, status: result.proposal.status });
          } catch (error) {
            errors.push({ mandateId: mandate.id, code: error.code ?? 'error', message: error.message });
          }
        }
      }
      const summary = { expired, reconciled, pending, pruned, planned: planned.length, errors: errors.length };
      if (onTick) onTick({ ...summary, planned, errors });
      return summary;
    } catch (error) {
      if (onTick) onTick({ error: error.message });
      return { error: error.message };
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => {
    tick().catch(() => {});
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return {
    tick,
    stop() {
      clearInterval(timer);
    },
  };
}
