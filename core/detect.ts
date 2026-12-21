import { align } from './analyze';
import { buildSteps, type Step } from './steps';
import type { RecordedEvent, Run } from './types';

/** How many times something must happen before it is offered as a task. */
export const TIMES = 3;
const GAP_MS = 10 * 60_000;
const MAX_STEPS = 40;
const MAX_REPEATS = 8;

export interface Found {
  name: string;
  sigs: string[];
  runs: Run[];
}

const host = (origin: string) => origin.replace(/^https?:\/\/(www\.)?/, '');
const day = (t: number) => new Date(t).toDateString();
const minuteOfDay = (t: number) => { const d = new Date(t); return d.getHours() * 60 + d.getMinutes(); };

/** The time of day something usually happens, in minutes, if it is steady across at least three days. */
export function usualTime(times: number[]): number | null {
  const byDay = new Map<string, number>();
  for (const t of times) if (!byDay.has(day(t))) byDay.set(day(t), minuteOfDay(t));
  const m = [...byDay.values()].sort((a, b) => a - b);
  if (m.length < TIMES || m[m.length - 1] - m[0] > 90) return null;
  return m[m.length >> 1];
}

export function nameOf(steps: Step[]): string {
  const last = steps.findLast((s) => s.commits && s.kind === 'click');
  if (last?.target) return `${last.target.label} on ${host(last.origin)}`;
  const search = steps.find((s) => s.kind === 'enter' || (s.kind === 'fill' && /search|find/i.test(s.target?.label ?? '')));
  if (search) return `Search ${host(search.origin)}`;
  const typed = steps.find((s) => s.kind === 'fill' || s.kind === 'paste');
  if (typed) return `Fill in ${host(typed.origin)}`;
  const sites = [...new Set(steps.map((s) => host(s.origin)))];
  return sites.length > 1 ? `${sites[0]} to ${sites[sites.length - 1]}` : `Open ${sites[0] ?? 'a page'}`;
}

/** 0 to 1: how alike two lists of steps are. */
export function similarity(a: string[], b: string[]): number {
  return a.length + b.length ? 1 - align(a, b).distance / (a.length + b.length) : 1;
}

/** Cuts one occurrence out of the log, with its own tab names. */
export function cut(events: RecordedEvent[], from: number, to: number): Run {
  let end = events.findLastIndex((e) => e.t <= to);
  // Keep what the last step caused: the form being sent and the page it led to.
  while (end + 1 < events.length && events[end + 1].t - to < 5000 && (events[end + 1].kind === 'submit' || events[end + 1].kind === 'popup' || (events[end + 1].kind === 'navigate' && events[end + 1].transition === 'link'))) end++;
  const part = events.slice(events.findIndex((e) => e.t >= from), end + 1);
  const names = new Map<string, string>();
  const name = (t: string) => { if (!names.has(t)) names.set(t, `tab${names.size + 1}`); return names.get(t)!; };
  const own = part.map((e) => ({ ...e, tab: name(e.tab), ...(e.opener && { opener: name(e.opener) }) }));
  const startedAt = own[0]?.startedAt ?? own[0]?.t ?? from;
  return { id: String(from), startedAt, endedAt: Math.max(to, startedAt), events: own };
}

interface Candidate { score: number; core: Step[]; spans: [number, number][] }

function candidate(steps: Step[], used: Set<number>, at: number[]): Candidate | null {
  const spans = at.map((i, k) => {
    let end = i + 1;
    while (end < steps.length && end - i < MAX_STEPS && end !== at[k + 1] && !used.has(end) && steps[end].t - steps[end - 1].t < GAP_MS) end++;
    return [i, end] as [number, number];
  }).slice(-MAX_REPEATS);
  if (spans.length < TIMES) return null;
  const sigs = spans.map(([a, b]) => steps.slice(a, b).map((s) => s.sig));

  // Compare everything with the occurrence that is most like the others.
  let ref = 0, best = Infinity;
  sigs.forEach((a, i) => {
    const d = sigs.reduce((n, b, j) => (i === j ? n : n + align(a, b).distance), 0);
    if (d < best) { best = d; ref = i; }
  });
  const maps = sigs.map((s) => align(sigs[ref], s).map);
  const core = sigs[ref].map((_, i) => i).filter((i) => maps.filter((m) => m[i] >= 0).length >= Math.max(2, spans.length * 0.6));
  if (new Set(core.map((i) => sigs[ref][i])).size < 3) return null;
  const coreSteps = core.map((i) => steps[spans[ref][0] + i]);
  // Clicking around is browsing. A task goes somewhere, enters something or saves something.
  if (!coreSteps.some((s) => s.commits || !['click', 'back', 'copy'].includes(s.kind))) return null;

  const good: [number, number][] = [];
  let matched = 0;
  maps.forEach((m, r) => {
    const hits = core.map((i) => m[i]).filter((x) => x >= 0);
    if (hits.length < core.length * 0.6) return;
    matched += hits.length;
    good.push([spans[r][0], spans[r][0] + Math.max(...hits)]);
  });
  if (good.length < TIMES) return null;
  const bonus = (coreSteps[0].kind === 'open' ? 0.5 : 0) + (coreSteps[coreSteps.length - 1].commits ? 1 : 0);
  return { score: matched + good.length * bonus, core: coreSteps, spans: good };
}

/** Finds things done at least three times, even when some occurrences skip or add a step. */
export function findTasks(log: RecordedEvent[]): Found[] {
  const events = [...log].sort((a, b) => a.t - b.t);
  if (!events.length) return [];
  const recent = events.slice(-1500);
  const steps = buildSteps({ id: 'log', startedAt: recent[0].t, endedAt: recent[recent.length - 1].t, events: recent }).sort((a, b) => a.t - b.t);
  const used = new Set<number>();
  const out: Found[] = [];
  while (out.length < 5) {
    const groups = new Map<string, number[]>();
    steps.forEach((s, i) => { if (!used.has(i)) groups.set(s.sig, [...(groups.get(s.sig) ?? []), i]); });
    let best: Candidate | null = null;
    for (const at of groups.values()) {
      if (at.length < TIMES) continue;
      const c = candidate(steps, used, at);
      if (c && (!best || c.score > best.score)) best = c;
    }
    if (!best) break;
    for (const [a, b] of best.spans) for (let i = a; i <= b; i++) used.add(i);
    out.push({ name: nameOf(best.core), sigs: best.core.map((s) => s.sig), runs: best.spans.map(([a, b]) => cut(recent, steps[a].t, steps[b].t)) });
  }
  return [...out, ...habits(events).filter((h) => !out.some((f) => f.sigs[0] === h.sigs[0]))];
}

/** A page opened at about the same time on at least three days. */
function habits(events: RecordedEvent[]): Found[] {
  const opens = new Map<string, RecordedEvent[]>();
  for (const e of events) if (e.kind === 'navigate' && e.transition === 'direct') {
    const k = `open|${e.origin}${e.path}`;
    const l = opens.get(k) ?? [];
    if (!l.length || day(l[l.length - 1].t) !== day(e.t)) l.push(e);
    opens.set(k, l);
  }
  return [...opens].filter(([, l]) => usualTime(l.map((e) => e.t)) !== null)
    .map(([sig, l]) => ({ name: `Open ${host(l[0].origin)}`, sigs: [sig], runs: l.slice(-MAX_REPEATS).map((e) => ({ id: String(e.t), startedAt: e.t, endedAt: e.t, events: [{ ...e, tab: 'tab1' }] })) }));
}
