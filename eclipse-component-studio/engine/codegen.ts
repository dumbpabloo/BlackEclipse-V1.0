import { createTwoFilesPatch } from 'diff';
import type { ChangeSet, EditSpec, GuardrailIssue, Handoff, TargetCode, TargetInfo, TargetState } from '../shared/types';
import type { ClassConfig } from './class-engine';
import { runGuardrails } from './guardrails';
import { RULE_BY_PROPERTY } from './scales';
import { applyEditsToSites, type AppliedSites } from './source';

export function formatEditValue(edit: EditSpec): string {
  if (!edit.value.trim()) return 'auto (removed)';
  const rule = RULE_BY_PROPERTY.get(edit.property);
  if (rule?.kind === 'color' && edit.value.startsWith('token:')) return edit.value.slice(6);
  if (rule && ['spacing', 'size', 'fontSize', 'borderWidth', 'radius'].includes(rule.kind) && /^-?\d+(\.\d+)?$/.test(edit.value.trim())) {
    return `${edit.value.trim()}px`;
  }
  return edit.value;
}

export function editSummary(edit: EditSpec): string {
  const rule = RULE_BY_PROPERTY.get(edit.property);
  const label = rule?.label ?? edit.property;
  const variant = edit.variant ? ` · ${edit.variant}` : '';
  return `${label}${variant} → ${formatEditValue(edit)}`;
}

function diffForTarget(info: TargetInfo, sourceText: string, applied: AppliedSites): string {
  let next = sourceText;
  const sorted = [...applied.sites].sort((a, b) => b.start - a.start);
  for (const site of sorted) {
    const before = sourceText.slice(site.start, site.end);
    if (before !== site.text) next = next.slice(0, site.start) + site.text + next.slice(site.end);
  }
  if (next === sourceText) return '';
  return createTwoFilesPatch(`a/${info.file}`, `b/${info.file}`, sourceText, next, '', '', { context: 2 });
}

export function buildTargetCode(info: TargetInfo, sourceText: string, applied: AppliedSites): TargetCode {
  const changed = applied.sites.filter((site, index) => site.text !== info.sites[index]?.text);
  const beforeLines = changed.map((site) => {
    const original = info.sites.find((s) => s.id === site.id);
    return `// ${site.file}:${site.line} — ${site.label}\n- ${original?.text ?? ''}`;
  });
  const afterLines = changed.map((site) => `// ${site.file}:${site.line} — ${site.label}\n+ ${site.text}`);
  return {
    file: info.file,
    sites: applied.sites.map((site, index) => ({
      id: site.id,
      label: site.label,
      line: info.sites[index]?.line ?? site.line,
      before: info.sites[index]?.text ?? '',
      after: site.text,
      changed: site.text !== (info.sites[index]?.text ?? ''),
    })),
    diff: diffForTarget(info, sourceText, applied),
    snippetBefore: beforeLines.join('\n\n'),
    snippetAfter: afterLines.join('\n\n'),
  };
}

export function compileTarget(info: TargetInfo, edits: EditSpec[], sourceText: string, config: ClassConfig): TargetState {
  const applied = applyEditsToSites(info.sites, edits, config);
  const classes = applied.previewClassName.split(/\s+/).filter(Boolean);
  const issues: GuardrailIssue[] = info.editable
    ? runGuardrails({ classes, tag: info.tag, edits })
    : [{ rule: 'source/unsupported', severity: 'warning', message: info.reason ?? 'This target cannot be edited automatically.' }];
  if (applied.errors.length > 0) {
    for (const message of applied.errors) {
      issues.push({ rule: 'edit/invalid-value', severity: 'error', message });
    }
  }
  return {
    key: info.key,
    info,
    edits,
    previewClassName: info.editable ? applied.previewClassName : info.sourceClasses.join(' '),
    issues,
    changeSummary: edits.map(editSummary),
    code: buildTargetCode(info, sourceText, applied),
  };
}

function unquote(text: string): string {
  return text.startsWith('"') ? text.slice(1, -1) : text;
}

function fence(text: string): string {
  return ['```tsx', text, '```'].join('\n');
}

export interface HandoffContext {
  projectName: string;
  fingerprint: string;
  baseRevision: string;
  indexedAt: string;
  sourceTexts: Record<string, string>;
  config: ClassConfig;
}

export function buildHandoff(states: TargetState[], ctx: HandoffContext): Handoff {
  const edited = states.filter((state) => state.edits.length > 0 && state.info.editable);

  interface Replacement {
    start: number;
    end: number;
    before: string;
    after: string;
    targetKey: string;
    label: string;
    line: number;
  }
  const replacementsByFile = new Map<string, Replacement[]>();
  let mergeErrors = 0;

  for (const state of edited) {
    const applied = applyEditsToSites(state.info.sites, state.edits, ctx.config);
    for (let i = 0; i < applied.sites.length; i += 1) {
      const before = state.info.sites[i]?.text ?? '';
      const after = applied.sites[i].text;
      if (before === after) continue;
      const list = replacementsByFile.get(state.info.file) ?? [];
      const duplicate = list.find((r) => r.start === applied.sites[i].start && r.end === applied.sites[i].end && r.after !== after);
      if (duplicate) mergeErrors += 1;
      if (!list.some((r) => r.start === applied.sites[i].start && r.end === applied.sites[i].end)) {
        list.push({ start: applied.sites[i].start, end: applied.sites[i].end, before, after, targetKey: state.key, label: applied.sites[i].label, line: applied.sites[i].line });
      }
      replacementsByFile.set(state.info.file, list);
    }
  }

  const files: ChangeSet['files'] = [];
  for (const [file, reps] of replacementsByFile) {
    const before = ctx.sourceTexts[file] ?? '';
    let after = before;
    for (const rep of [...reps].sort((a, b) => b.start - a.start)) {
      if (before.slice(rep.start, rep.end) !== rep.before) {
        mergeErrors += 1;
        continue;
      }
      after = after.slice(0, rep.start) + rep.after + after.slice(rep.end);
    }
    if (after !== before) {
      files.push({
        file,
        changes: reps.length,
        before,
        after,
        diff: createTwoFilesPatch(`a/${file}`, `b/${file}`, before, after, '', '', { context: 3 }),
      });
    }
  }

  const allIssues = edited.flatMap((state) => state.issues);
  const errors = allIssues.filter((i) => i.severity === 'error').length + mergeErrors;
  const warnings = allIssues.filter((i) => i.severity === 'warning').length;
  const status: ChangeSet['status'] = edited.length === 0
    ? 'clean'
    : errors > 0
      ? 'blocked'
      : warnings > 0
        ? 'needs-review'
        : 'ready';

  const changeSet: ChangeSet = {
    status,
    targetCount: edited.length,
    fileCount: files.length,
    errors,
    warnings,
    files,
  };

  const lines: string[] = [];
  lines.push('# Eclipse Component Studio — Change Handoff');
  lines.push('');
  lines.push(`Project: ${ctx.projectName}`);
  lines.push(`Base revision: ${ctx.baseRevision}`);
  lines.push(`Source fingerprint: ${ctx.fingerprint} (indexed ${ctx.indexedAt})`);
  const statusLabel = status === 'clean' ? 'No pending changes' : status === 'ready' ? 'Ready' : status === 'needs-review' ? `Needs review (${warnings} warning${warnings === 1 ? '' : 's'})` : `Blocked (${errors} error${errors === 1 ? '' : 's'})`;
  lines.push(`Status: ${statusLabel}`);
  lines.push('Studio did not modify any repository file. This handoff is generated from a read-only index.');
  lines.push('');

  if (edited.length === 0) {
    lines.push('No edits have been made yet. Select an element and change a property in the Design panel.');
  } else {
    lines.push('## Summary');
    lines.push('');
    lines.push('| File | Scope | Change |');
    lines.push('| --- | --- | --- |');
    for (const state of edited) {
      for (const summary of state.changeSummary) {
        lines.push(`| \`${state.info.file}\` | ${state.info.componentName ?? state.info.tag} · ${state.info.siteSummary} | ${summary.replace(/\|/g, '\\|')} |`);
      }
    }
    lines.push('');
    lines.push(`These edits affect ${edited.length} selected target${edited.length === 1 ? '' : 's'} across ${files.length} file${files.length === 1 ? '' : 's'}.`);
    lines.push('');

    let changeIndex = 0;
    for (const file of files) {
      changeIndex += 1;
      lines.push(`## Change ${changeIndex} — \`${file.file}\``);
      lines.push('');
      const reps = (replacementsByFile.get(file.file) ?? []).sort((a, b) => a.start - b.start);
      for (const rep of reps) {
        lines.push(`### ${rep.label} (source line ${rep.line} at index time)`);
        lines.push('');
        lines.push('Find this class string:');
        lines.push('');
        lines.push(fence(unquote(`"${rep.before}"`)));
        lines.push('');
        lines.push('Replace it with:');
        lines.push('');
        lines.push(fence(unquote(`"${rep.after}"`)));
        lines.push('');
      }
      lines.push('Unified diff (for reference):');
      lines.push('');
      lines.push('```diff');
      lines.push(file.diff.trimEnd());
      lines.push('```');
      lines.push('');
    }

    const issuesWithMessages = edited.flatMap((state) => state.issues.filter((i) => i.severity !== 'info'));
    if (issuesWithMessages.length > 0) {
      lines.push('## Guardrail review');
      lines.push('');
      for (const issue of issuesWithMessages) {
        lines.push(`- **${issue.severity.toUpperCase()} · ${issue.rule}** — ${issue.message}`);
      }
      lines.push('');
    }

    lines.push('## Preconditions (check before editing)');
    lines.push('');
    lines.push('- Each "Find this class string" block above must still exist in the named file. If it does not, stop and report the drift; do not approximate the replacement or search for similar classes in other files.');
    lines.push('- Apply only the class-string replacements listed above. Keep the surrounding JSX, props, imports and formatting intact.');
    lines.push('');
    lines.push('## Do not change');
    lines.push('');
    lines.push('- Data fetching, props, event handlers, chart options, or any file not listed above.');
    lines.push('- Do not add Studio debug attributes (`data-ecs-*`) or preview-only variant classes.');
    lines.push('- Do not replace `glass-card` / glass tiers with opaque backgrounds or add `backdrop-blur-*` on glass surfaces.');
    lines.push('');
  }

  lines.push('## Verification (run from `Black-Eclipse-site/`)');
  lines.push('');
  lines.push('1. `npx tsc --noEmit`');
  lines.push('2. `npm run test`');
  lines.push('3. UI change: run `npm run desktop:refresh` so the desktop window serves the rebuilt interface, then verify the change in dark and light mode.');
  lines.push('');

  return { markdown: lines.join('\n'), changeSet };
}
