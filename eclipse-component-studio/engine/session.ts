import crypto from 'node:crypto';
import type { EditSpec, GuardrailIssue, Handoff, IncomingTarget, SessionState, TargetInfo, TargetState } from '../shared/types';
import type { ClassConfig } from './class-engine';
import { buildHandoff, compileTarget, editSummary } from './codegen';
import { readProjectFile, usageForComponent, type ProjectIndex } from './indexer';
import { buildTargetModel } from './source';
import { compilePreviewCss } from './tailwind-compile';

interface StoredTarget {
  info: TargetInfo;
  sourceText: string;
  edits: EditSpec[];
}

interface Snapshot {
  label: string;
  activeKey: string | null;
  edits: Record<string, EditSpec[]>;
}

interface Session {
  id: string;
  scenarioId: string;
  targets: Map<string, StoredTarget>;
  order: string[];
  activeKey: string | null;
  history: Snapshot[];
  future: Snapshot[];
  lastLabel: string | null;
}

export class SessionManager {
  private sessions = new Map<string, Session>();

  constructor(private getIndex: () => ProjectIndex | null) {}

  clearAll(): void {
    this.sessions.clear();
  }

  private requireIndex(): ProjectIndex {
    const index = this.getIndex();
    if (!index) throw new Error('No Eclipse project is open. Open the Eclipse project first.');
    return index;
  }

  private config(index: ProjectIndex): ClassConfig {
    return { spacingPx: index.css.spacingPx, radiusPx: index.css.radiusPx };
  }

  private getSession(id: string): Session {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`Unknown session "${id}"`);
    return session;
  }

  start(scenarioId: string): { id: string; scenarioId: string } {
    this.requireIndex();
    const id = `s_${crypto.randomBytes(6).toString('hex')}`;
    this.sessions.set(id, {
      id,
      scenarioId,
      targets: new Map(),
      order: [],
      activeKey: null,
      history: [],
      future: [],
      lastLabel: null,
    });
    return { id, scenarioId };
  }

  private snapshot(session: Session, label: string | null): Snapshot {
    const edits: Record<string, EditSpec[]> = {};
    for (const [key, target] of session.targets) edits[key] = target.edits.map((e) => ({ ...e }));
    return { label: label ?? 'edit', activeKey: session.activeKey, edits };
  }

  private pushHistory(session: Session, label: string): void {
    session.history.push(this.snapshot(session, label));
    if (session.history.length > 100) session.history.shift();
    session.future = [];
    session.lastLabel = label;
  }

  private restore(session: Session, snapshot: Snapshot): void {
    for (const [key, target] of session.targets) {
      target.edits = (snapshot.edits[key] ?? []).map((e) => ({ ...e }));
    }
    if (snapshot.activeKey && session.targets.has(snapshot.activeKey)) session.activeKey = snapshot.activeKey;
  }

  async select(sessionId: string, incoming: IncomingTarget): Promise<SessionState> {
    const index = this.requireIndex();
    const session = this.getSession(sessionId);
    const existingKey = `${incoming.instanceId}:${incoming.anchor}`;
    const existing = session.targets.get(existingKey);
    if (existing) {
      session.activeKey = existingKey;
      return this.state(session);
    }

    const parsedFile = /^(.*):\d+:\d+$/.exec(incoming.anchor)?.[1];
    if (!parsedFile) throw new Error(`Malformed source anchor "${incoming.anchor}"`);
    const sourceText = readProjectFile(index, parsedFile);
    if (sourceText == null) throw new Error(`Source file not found in the Eclipse checkout: ${parsedFile}`);

    const built = buildTargetModel({
      file: parsedFile,
      text: sourceText,
      anchor: incoming.anchor,
      usageCount: usageForComponent(index, null),
      incoming,
    });
    if ('error' in built) throw new Error(built.error);
    // Recompute impact from the enclosing component where we can.
    const componentOwners = built.info.owners.filter((name) => /^[A-Z]/.test(name));
    built.info.usageCount = componentOwners.reduce((max, name) => Math.max(max, usageForComponent(index, name)), 0);

    session.targets.set(existingKey, { info: built.info, sourceText, edits: [] });
    session.order.push(existingKey);
    session.activeKey = existingKey;
    return this.state(session);
  }

  async edit(sessionId: string, edit: EditSpec): Promise<SessionState> {
    const index = this.requireIndex();
    const session = this.getSession(sessionId);
    const activeKey = session.activeKey;
    if (!activeKey) throw new Error('Select an element in the preview before editing.');
    const target = session.targets.get(activeKey);
    if (!target) throw new Error('The selected element is no longer in this session.');
    if (!target.info.editable) throw new Error(target.info.reason ?? 'This element is not editable.');

    const previous = target.edits;
    const nextEdits = previous.filter((e) => !(e.property === edit.property && (e.variant ?? '') === (edit.variant ?? '')));
    nextEdits.push({ property: edit.property, value: edit.value, variant: edit.variant || undefined });
    target.edits = nextEdits;
    const candidate = compileTarget(target.info, target.edits, target.sourceText, this.config(index));
    const invalid = candidate.issues.find((issue) => issue.rule === 'edit/invalid-value');
    if (invalid) {
      target.edits = previous;
      throw new Error(invalid.message);
    }
    // Snapshot the previous state with a human label for this mutation.
    const label = editSummary(edit);
    session.history.push({ label, activeKey, edits: Object.fromEntries([...session.targets].map(([key, t]) => [key, (key === activeKey ? previous : t.edits).map((e) => ({ ...e }))])) });
    if (session.history.length > 100) session.history.shift();
    session.future = [];
    session.lastLabel = label;
    return this.state(session);
  }

  /** Apply several semantic edits as one history step (used by Inspector paste CSS). */
  async applyEdits(sessionId: string, edits: EditSpec[]): Promise<SessionState> {
    const index = this.requireIndex();
    const session = this.getSession(sessionId);
    const activeKey = session.activeKey;
    if (!activeKey) throw new Error('Select an element in the preview before editing.');
    const target = session.targets.get(activeKey);
    if (!target) throw new Error('The selected element is no longer in this session.');
    if (!target.info.editable) throw new Error(target.info.reason ?? 'This element is not editable.');
    if (!Array.isArray(edits) || edits.length === 0) throw new Error('Paste at least one CSS declaration.');
    if (edits.length > 200) throw new Error('Too many style declarations to paste at once (max 200).');

    const previous = target.edits;
    let nextEdits = [...previous];
    for (const edit of edits) {
      nextEdits = nextEdits.filter((e) => !(e.property === edit.property && (e.variant ?? '') === (edit.variant ?? '')));
      nextEdits.push({ property: edit.property, value: edit.value, variant: edit.variant || undefined });
    }
    target.edits = nextEdits;
    const candidate = compileTarget(target.info, target.edits, target.sourceText, this.config(index));
    const invalid = candidate.issues.find((issue) => issue.rule === 'edit/invalid-value');
    if (invalid) {
      target.edits = previous;
      throw new Error(invalid.message);
    }
    const label = edits.length === 1 ? editSummary(edits[0]) : `apply ${edits.length} styles`;
    session.history.push({
      label,
      activeKey,
      edits: Object.fromEntries([...session.targets].map(([key, t]) => [key, (key === activeKey ? previous : t.edits).map((e) => ({ ...e }))])),
    });
    if (session.history.length > 100) session.history.shift();
    session.future = [];
    session.lastLabel = label;
    return this.state(session);
  }

  async resetAll(sessionId: string): Promise<SessionState> {
    const session = this.getSession(sessionId);
    const hasEdits = [...session.targets.values()].some((target) => target.edits.length > 0);
    if (!hasEdits) return this.state(session);
    this.pushHistory(session, 'reset all edits');
    for (const target of session.targets.values()) target.edits = [];
    return this.state(session);
  }

  async resetActive(sessionId: string): Promise<SessionState> {
    const session = this.getSession(sessionId);
    const activeKey = session.activeKey;
    if (!activeKey) return this.state(session);
    const target = session.targets.get(activeKey);
    if (!target || target.edits.length === 0) return this.state(session);
    this.pushHistory(session, 'reset selected target');
    target.edits = [];
    return this.state(session);
  }

  async undo(sessionId: string): Promise<SessionState> {
    const session = this.getSession(sessionId);
    const snapshot = session.history.pop();
    if (!snapshot) return this.state(session);
    session.future.push(this.snapshot(session, snapshot.label));
    this.restore(session, snapshot);
    session.lastLabel = snapshot.label;
    return this.state(session);
  }

  async redo(sessionId: string): Promise<SessionState> {
    const session = this.getSession(sessionId);
    const snapshot = session.future.pop();
    if (!snapshot) return this.state(session);
    session.history.push(this.snapshot(session, snapshot.label));
    this.restore(session, snapshot);
    session.lastLabel = snapshot.label;
    return this.state(session);
  }

  async stateById(sessionId: string): Promise<SessionState> {
    return this.state(this.getSession(sessionId));
  }

  private async state(session: Session): Promise<SessionState> {
    const index = this.requireIndex();
    const config = this.config(index);
    const states: TargetState[] = [];
    for (const key of session.order) {
      const target = session.targets.get(key);
      if (!target) continue;
      states.push(compileTarget(target.info, target.edits, target.sourceText, config));
    }
    const sourceTexts: Record<string, string> = {};
    for (const state of states) {
      if (state.edits.length > 0 && !(state.info.file in sourceTexts)) {
        sourceTexts[state.info.file] = readProjectFile(index, state.info.file) ?? '';
      }
    }
    const handoff: Handoff = buildHandoff(states, {
      projectName: `${index.packageName} ${index.packageVersion}`,
      fingerprint: index.summary.fingerprint,
      baseRevision: index.summary.baseRevision,
      indexedAt: index.summary.indexedAt,
      sourceTexts,
      config,
    });

    const allClasses = new Set<string>();
    for (const state of states) {
      for (const cls of state.previewClassName.split(/\s+/)) if (cls) allClasses.add(cls);
    }
    let previewCss = '';
    if (allClasses.size > 0) {
      try {
        previewCss = await compilePreviewCss(index.siteRoot, [...allClasses]);
      } catch (error) {
        // Preview CSS failure must not hide the edit; the UI shows the error and can fall back to baseline CSS.
        previewCss = `/* tailwind preview compile failed: ${error instanceof Error ? error.message.replace(/\*\//g, '') : 'unknown error'} */`;
      }
    }

    const totalEdits = states.reduce((sum, state) => sum + state.edits.length, 0);
    return {
      id: session.id,
      scenarioId: session.scenarioId,
      activeKey: session.activeKey,
      targets: states,
      preview: states.map((state) => ({ instanceId: state.info.instanceId, anchor: state.info.anchor, className: state.previewClassName })),
      previewCss,
      handoff,
      canUndo: session.history.length > 0,
      canRedo: session.future.length > 0,
      totalEdits,
      undoLabel: session.history.length > 0 ? session.history[session.history.length - 1].label : null,
      redoLabel: session.future.length > 0 ? session.future[session.future.length - 1].label : null,
    };
  }
}

export type { GuardrailIssue };
