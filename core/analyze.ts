import type { Bundle, MaskedValue } from './types';
import { buildSteps, type Step } from './steps';

export const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** For each position in `ref`, the matching index in `run`, or -1. */
export function align(ref: string[], run: string[]): { map: number[]; distance: number } {
  const n = ref.length, m = run.length;
  const d = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++)
      d[i][j] = ref[i - 1] === run[j - 1] ? d[i - 1][j - 1] : 1 + Math.min(d[i - 1][j], d[i][j - 1]);
  const map = new Array<number>(n).fill(-1);
  for (let i = n, j = m; i > 0 && j > 0; ) {
    if (ref[i - 1] === run[j - 1]) { map[--i] = --j; }
    else if (d[i - 1][j] <= d[i][j - 1]) i--;
    else j--;
  }
  return { map, distance: d[n][m] };
}

export interface MergedStep {
  step: Step;
  /** The same step in each run, or null where that run skipped it. */
  perRun: (Step | null)[];
  seen: number;
  medianMs: number;
  medianWaitMs: number;
  corrections: number;
  reordered: boolean;
  commits: boolean;
}

export interface Transfer { from: string; to: string; fromApp: string; toApp: string; runs: number; how: 'pasted' | 'retyped' | 'both' }
export interface Variation { title: string; runs: number[]; after: string | null }

export interface Analysis {
  name: string;
  runCount: number;
  steps: MergedStep[];
  runs: { id: string; startedAt: number; activeMs: number; elapsedMs: number; stepCount: number; appSwitches: number }[];
  medianActiveMs: number;
  medianElapsedMs: number;
  transfers: Transfer[];
  extras: Variation[];
  skipped: Variation[];
  apps: string[];
  referenceRun: number;
}

const app = (origin: string) => origin.replace(/^https?:\/\//, '');

function findTransfers(all: Step[][]): Transfer[] {
  const found = new Map<string, Transfer & { hows: Set<string> }>();
  for (const steps of all) {
    const origin = new Map<string, Step>();
    const inRun = new Set<string>();
    for (const s of steps) {
      const v: MaskedValue | undefined = s.value;
      if (s.secret) continue;
      if (s.kind === 'copy' && v && v.len > 1) { if (!origin.has(v.loose)) origin.set(v.loose, s); continue; }
      if (s.kind !== 'fill' && s.kind !== 'paste') continue;
      const key = s.pasted ?? v;
      if (!key || key.len < 2) continue;
      const src = origin.get(key.loose);
      if (!src) origin.set(key.loose, s);
      if ((src && src.sig !== s.sig) || (!src && s.pasted)) {
        const label = (x: Step) => x.target?.label || app(x.origin);
        const id = `${src?.sig ?? 'outside'}→${s.sig}`;
        if (inRun.has(id)) continue;
        inRun.add(id);
        const t = found.get(id) ?? {
          from: src ? label(src) : 'Outside the browser', fromApp: src ? app(src.origin) : '',
          to: label(s), toApp: app(s.origin), runs: 0, how: 'pasted' as const, hows: new Set<string>(),
        };
        t.runs++; t.hows.add(s.pasted ? 'pasted' : 'retyped');
        found.set(id, t);
      }
    }
  }
  // A match in only a small share of runs is probably two fields that happened to agree.
  return [...found.values()]
    .filter((t) => t.runs * 2 >= all.length)
    .map(({ hows, ...t }) => ({ ...t, how: hows.size > 1 ? ('both' as const) : ([...hows][0] as 'pasted' | 'retyped') }))
    .sort((a, b) => b.runs - a.runs);
}

export function analyze(bundle: Bundle): Analysis {
  const runs = bundle.runs.filter((r) => r.events.length);
  const all = runs.map(buildSteps);
  const sigs = all.map((s) => s.map((x) => x.sig));

  // The reference is the run most like all the others.
  let ref = 0, best = Infinity;
  sigs.forEach((a, i) => {
    const total = sigs.reduce((sum, b, j) => (i === j ? sum : sum + align(a, b).distance), 0);
    if (total < best) { best = total; ref = i; }
  });

  const maps = sigs.map((s) => align(sigs[ref], s).map);
  const moved = new Set<number>();
  const extraIdx = maps.map((map, r) => {
    const used = new Set(map.filter((x) => x >= 0));
    map.forEach((x, i) => {
      if (x >= 0) return;
      const j = sigs[r].findIndex((s, k) => !used.has(k) && s === sigs[ref][i]);
      if (j >= 0) { map[i] = j; used.add(j); moved.add(i); }
    });
    return sigs[r].map((_, k) => k).filter((k) => !used.has(k));
  });

  const everyStep: MergedStep[] = all[ref].map((step, i) => {
    const perRun = maps.map((m, r) => (m[i] >= 0 ? all[r][m[i]] : null));
    const present = perRun.filter((s): s is Step => !!s);
    return {
      step, perRun, seen: present.length,
      medianMs: median(present.map((s) => s.activeMs)), medianWaitMs: median(present.map((s) => s.waitMs)),
      corrections: present.reduce((n, s) => n + s.corrections, 0),
      reordered: moved.has(i), commits: present.some((s) => s.commits),
    };
  });

  // A step most runs never did is an exception, even if the reference run did it.
  const steps = everyStep.filter((m) => m.seen * 2 >= runs.length);
  everyStep.forEach((m, i) => {
    if (m.seen * 2 < runs.length) m.perRun.forEach((s, r) => { if (s) extraIdx[r].push(maps[r][i]); });
  });

  const extras = new Map<string, Variation>();
  extraIdx.forEach((idx, r) => idx.forEach((k) => {
    const s = all[r][k];
    const v = extras.get(s.sig) ?? { title: s.title, runs: [], after: k ? all[r][k - 1].title : null };
    if (!v.runs.includes(r + 1)) v.runs.push(r + 1);
    extras.set(s.sig, v);
  }));

  const runInfo = runs.map((r, i) => ({
    id: r.id, startedAt: r.startedAt,
    activeMs: all[i].reduce((n, s) => n + s.activeMs, 0),
    elapsedMs: Math.max(0, r.endedAt - r.startedAt),
    stepCount: all[i].length,
    appSwitches: all[i].filter((s, k) => k > 0 && s.origin !== all[i][k - 1].origin).length,
  }));

  return {
    name: bundle.name, runCount: runs.length, steps, runs: runInfo, referenceRun: ref,
    medianActiveMs: median(runInfo.map((r) => r.activeMs)), medianElapsedMs: median(runInfo.map((r) => r.elapsedMs)),
    transfers: findTransfers(all), extras: [...extras.values()],
    skipped: steps.map((m, i) => ({ m, i })).filter(({ m }) => m.seen < runs.length).map(({ m, i }) => ({
      title: m.step.title, runs: m.perRun.flatMap((s, r) => (s ? [] : [r + 1])), after: i ? steps[i - 1].step.title : null,
    })),
    apps: [...new Set(all.flat().map((s) => app(s.origin)))],
  };
}
