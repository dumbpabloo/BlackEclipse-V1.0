import React from 'react';
import { createRoot } from 'react-dom/client';
import './.ecs-entry.css';
import './preview.css';
import { SCENARIO_COMPONENTS } from './scenarios';
import { initRuntime } from './runtime';
import { SCENARIOS } from '../shared/scenarios';

const params = new URLSearchParams(window.location.search);
const scenarioId = params.get('scenario') || SCENARIOS[0].id;
const Scenario = SCENARIO_COMPONENTS[scenarioId];

function MissingScenario() {
  return (
    <div className="rounded-2xl border border-white/15 glass-card p-6 text-sm text-foreground">
      <p className="font-medium">Preview scenario not found</p>
      <p className="mt-1 text-muted-foreground">{scenarioId}</p>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <div className="ecs-scenario">{Scenario ? <Scenario /> : <MissingScenario />}</div>
  </React.StrictMode>,
);

window.setTimeout(() => initRuntime(scenarioId), 0);
