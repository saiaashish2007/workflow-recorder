import { analyze } from './analyze';
import { bind, positional } from './codegen';
import { generic, type StepKind } from './steps';
import type { Locator, Run } from './types';

/** Something the task needs. Its text is looked up by name when the task runs. */
export interface Field {
  name: string;
  label: string;
  /** Changes from one time to the next, so the person is asked. */
  changes: boolean;
  /** Hash of the latest value, used to look it up in memory. */
  fp: string | null;
}
export interface PlanStep {
  kind: StepKind;
  title: string;
  tab: string;
  /** For open: a fixed address, unless `value` names a field. */
  url?: string;
  value?: string;
  text?: string;
  row?: string;
  locators: Locator[];
  /** A list to pick from by position. */
  nth?: { css: string; pos: number };
  frame?: string;
  checked?: boolean;
  secret?: boolean;
  opensTab?: string;
  leadsTo?: string;
  /** Saves or sends something, so a person says yes first. */
  ask: boolean;
}
export interface Plan { steps: PlanStep[]; fields: Field[]; ms: number; count: number }

/** Turns past occurrences into steps the extension can repeat. */
export function makePlan(name: string, runs: Run[]): Plan {
  const a = analyze({ format: 'workflow-recorder', version: 1, name, exportedAt: 0, runs });
  const { params, binding } = bind(a, a.steps.map((_, i) => i));
  const used = new Set<string>();
  const ref = (i: number, part: string) => { const p = binding.get(`${i}:${part}`); if (p) used.add(p.name); return p?.name; };
  const steps: PlanStep[] = [];
  const opened = new Set<string>(a.steps.map((m) => m.step.opensTab).filter((t): t is string => !!t));

  a.steps.forEach((m, i) => {
    const s = m.step, base = { kind: s.kind, title: s.title, tab: s.tab, ask: false, locators: [] as Locator[] };
    const here = s.origin + (s.path.includes(':id') ? '' : s.path);
    if (s.kind === 'open') { opened.add(s.tab); steps.push({ ...base, url: here, value: s.start ? undefined : ref(i, 'value') }); return; }
    // The page was already open when the person started, so open it first.
    if (!opened.has(s.tab)) { opened.add(s.tab); steps.push({ ...base, kind: 'open', title: `Open ${s.origin.replace(/^https?:\/\//, '')}`, url: here }); }
    if (s.kind === 'copy') {
      const p = binding.get(`${i}:value`);
      if (p?.source === 'read') steps.push({ ...base, value: p.name, locators: s.target?.locators ?? [], frame: s.target?.frame });
      return;
    }
    const all = m.perRun.filter((x) => !!x);
    const css = s.target?.locators.find((l) => l.by === 'css');
    const pos = s.target?.pos;
    const samePlace = !!s.target?.text && a.runCount > 1 && css && pos !== undefined && all.every((x) => x.target?.pos === pos) && new Set(all.map((x) => x.target?.text?.fp)).size > 1;
    const found = s.target?.locators ?? [], named = found.filter((l) => !positional(l));
    const leads = all.map((x) => (x.leadsTo ? x.leadsTo.origin + x.leadsTo.path : ''));
    steps.push({
      ...base,
      title: samePlace ? `Open ${pos === 0 ? 'the first' : `number ${pos! + 1}`} in the list` : s.title,
      ask: m.commits, secret: s.secret, checked: s.checked, frame: s.target?.frame, opensTab: s.opensTab,
      locators: named.length ? named : found,
      ...(samePlace ? { nth: { css: generic(css.value), pos: pos! } } : s.target?.text ? { text: ref(i, 'text') } : {}),
      ...(s.target?.row && !s.target.text ? { row: ref(i, 'row') } : {}),
      ...(['fill', 'select', 'radio', 'upload'].includes(s.kind) && !s.secret ? { value: ref(i, 'value') } : {}),
      ...(leads[0] && leads.every((l) => l === leads[0]) ? { leadsTo: leads[0] } : {}),
    });
    if (s.opensTab) opened.add(s.opensTab);
  });

  const fp = (name: string) => {
    for (const [k, p] of binding) if (p.name === name) {
      const [i, part] = k.split(':');
      const last = a.steps[Number(i)].perRun.findLast((x) => !!x);
      const v = part === 'text' ? last?.target?.text : part === 'row' ? last?.target?.row?.value : last?.value;
      if (v) return v.fp;
    }
    return null;
  };
  return {
    steps, ms: a.medianActiveMs, count: a.runCount,
    fields: params.filter((p) => used.has(p.name) && (p.source === 'column' || p.source === 'constant')).map((p) => ({ name: p.name, label: p.label, changes: p.source === 'column', fp: fp(p.name) })),
  };
}
