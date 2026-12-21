import type { MaskedValue, RecordedEvent, Run, Target } from './types';

/** Gaps longer than this count as waiting, not hands-on work. */
export const IDLE_MS = 60_000;

export type StepKind = 'open' | 'back' | 'click' | 'fill' | 'select' | 'radio' | 'check' | 'upload' | 'enter' | 'copy' | 'paste';

export interface Step {
  kind: StepKind;
  tab: string;
  origin: string;
  path: string;
  target?: Target;
  value?: MaskedValue;
  pasted?: MaskedValue;
  secret?: boolean;
  checked?: boolean;
  wholeElement?: boolean;
  start?: boolean;
  t: number;
  activeMs: number;
  waitMs: number;
  /** This step appears to save, send or change something. */
  commits: boolean;
  corrections: number;
  opensTab?: string;
  leadsTo?: { origin: string; path: string };
  sig: string;
  title: string;
}

const COMMIT_WORDS =
  /\b(submit|save|send|post|pay|confirm|approve|reject|decline|delete|remove|create|add|update|publish|place|order|buy|purchase|book|issue|release|transfer|file|finish|complete|done|apply|upload|import|archive|void|cancel|sign|accept|register|enroll|assign|close|merge|process|record|log|invoice|charge|refund|ok|yes)\b/i;
const HARMLESS = /\b(search|filter|sort|sign in|log in|login|log out|next page|previous page|clear filters)\b/i;

export const looksLikeCommit = (name: string) => COMMIT_WORDS.test(name) && !HARMLESS.test(name);

export const generic = (css: string) => css.replace(/:nth-of-type\(\d+\)/g, '');

function targetKey(t?: Target): string {
  if (!t) return '';
  const css = t.locators.find((l) => l.by === 'css');
  if (t.text) return `data:${t.role ?? t.tag}:${css ? generic(css.value) : t.label}`;
  return `${t.role ?? t.tag}:${t.label || (css ? generic(css.value) : '')}`;
}

function signature(kind: StepKind, e: RecordedEvent): string {
  if (kind === 'open') return e.transition === 'start' && e.path.includes(':id') ? `start|${e.origin}` : `open|${e.origin}${e.path}`;
  if (kind === 'copy') {
    const css = e.target?.locators.find((l) => l.by === 'css');
    return `copy|${e.origin}${e.path}|${css ? generic(css.value) : e.target?.label ?? ''}`;
  }
  return `${kind}|${e.origin}${e.path}|${targetKey(e.target)}`;
}

const host = (origin: string) => origin.replace(/^https?:\/\//, '');

function title(kind: StepKind, e: RecordedEvent): string {
  const l = e.target?.label || 'unnamed item';
  switch (kind) {
    case 'open': return `Open ${host(e.origin)}${e.path === '/' ? '' : e.path}`;
    case 'back': return 'Go back one page';
    case 'click': return e.target?.text ? `Open the matching item (${l})` : `Click “${l}”`;
    case 'fill': return `${e.pasted ? 'Paste into' : 'Type into'} “${l}”`;
    case 'select': case 'radio': return `Choose “${l}”`;
    case 'check': return `${e.checked ? 'Tick' : 'Untick'} “${l}”`;
    case 'upload': return `Attach a file to “${l}”`;
    case 'enter': return `Press Enter in “${l}”`;
    case 'copy': return e.target ? `Copy “${l}”` : `Copy from ${host(e.origin)}`;
    case 'paste': return `Paste into ${host(e.origin)}`;
  }
}

/** Turns the raw event stream of one run into the steps a person would describe. */
export function buildSteps(run: Run): Step[] {
  const steps: Step[] = [];
  let clock = run.startedAt;
  const lastIn = (tab: string) => steps.findLast((s) => s.tab === tab);

  const push = (kind: StepKind, e: RecordedEvent, commits = false) => {
    const began = Math.max(clock, Math.min(e.startedAt ?? e.t, e.t));
    const gap = began - clock;
    const typing = Math.max(0, e.t - began);
    const idle = gap > IDLE_MS;
    steps.push({
      kind, tab: e.tab, origin: e.origin, path: e.path, target: e.target, value: kind === 'open' ? e.urlValue : e.value,
      pasted: e.pasted, secret: e.secret, checked: e.checked, wholeElement: e.wholeElement,
      start: kind === 'open' && e.transition === 'start', t: e.t,
      activeMs: typing + (idle ? 0 : gap), waitMs: idle ? gap : 0,
      commits, corrections: 0, sig: signature(kind, e), title: title(kind, e),
    });
    clock = Math.max(clock, e.t);
  };

  const events = run.events.map((e, i) => ({ e, i })).sort((a, b) => a.e.t - b.e.t || a.i - b.i).map((x) => x.e);

  for (const e of events) {
    const prev = lastIn(e.tab);
    switch (e.kind) {
      case 'switch': break;
      case 'popup': {
        const opener = e.opener ? lastIn(e.opener) : undefined;
        if (opener && (opener.kind === 'click' || opener.kind === 'enter')) opener.opensTab = e.tab;
        break;
      }
      case 'navigate': {
        if (e.transition === 'start') { push('open', e); break; }
        if (e.transition === 'direct') {
          // Landing somewhere and immediately typing another address is one step.
          if (prev?.start) steps.splice(steps.indexOf(prev), 1);
          push('open', e);
          break;
        }
        if (e.transition === 'back') { push('back', e); break; }
        const cause = steps.findLast((s) => s.opensTab === e.tab || s.tab === e.tab);
        if (cause && (cause.kind === 'click' || cause.kind === 'enter') && e.t - cause.t < 15_000)
          cause.leadsTo = { origin: e.origin, path: e.path };
        break;
      }
      case 'click': {
        // Pressing Enter in a form also fires a click on its submit button.
        if (prev?.kind === 'enter' && e.viaKeyboard && e.t - prev.t < 150) {
          if (looksLikeCommit(e.target?.label ?? '')) prev.commits = true;
          break;
        }
        const role = e.target?.role;
        const plainLink = role === 'link' || role === 'tab' || !!e.target?.text;
        push('click', e, !plainLink && looksLikeCommit(e.target?.label ?? ''));
        break;
      }
      case 'submit': {
        if (prev && (prev.kind === 'click' || prev.kind === 'enter') && e.t - prev.t < 1500) {
          if (e.method === 'post' && !e.search) prev.commits = true;
          else if (e.method === 'get' || e.search) prev.commits = looksLikeCommit(prev.target?.label ?? '') && !e.search && prev.commits;
        }
        break;
      }
      case 'fill': case 'select': case 'radio': case 'check': case 'upload': {
        const sig = signature(e.kind, e);
        push(e.kind, e);
        // Going back to fix a field before moving on is a correction, not a new step.
        for (let i = steps.length - 2; i >= 0; i--) {
          const s = steps[i];
          if (['click', 'enter', 'open', 'back'].includes(s.kind)) break;
          if (s.sig === sig && s.tab === e.tab) {
            const now = steps[steps.length - 1];
            now.activeMs += s.activeMs; now.waitMs += s.waitMs; now.corrections = s.corrections + 1;
            steps.splice(i, 1);
            break;
          }
        }
        break;
      }
      case 'enter': case 'copy': case 'paste': push(e.kind, e); break;
    }
  }
  // Tabs that only came to the front, for example when another one closed, are not part of the task.
  return steps.filter((s, i) => {
    if (!s.start || steps.length === 1 || steps.some((x) => x !== s && x.tab === s.tab)) return true;
    const next = steps[i + 1];
    if (next) { next.activeMs += s.activeMs; next.waitMs += s.waitMs; }
    return false;
  });
}
