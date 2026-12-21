import type { PlanStep } from '../../core/plan';
import type { EventKind, Locator, RecordedEvent, Run } from '../../core/types';

/** What the page sends to the background worker. Raw text is never written to disk from here. */
export interface RawTarget {
  tag: string; role?: string; label: string; locators: Locator[]; pos?: number;
  rawText?: string; rawRow?: { value: string; column: string }; inFrame?: boolean;
}
export interface RawMessage {
  type: 'event';
  kind: EventKind;
  t: number;
  href: string;
  target?: RawTarget;
  rawValue?: string;
  rawPasted?: string;
  startedAt?: number;
  checked?: boolean;
  secret?: boolean;
  wholeElement?: boolean;
  method?: 'get' | 'post';
  search?: boolean;
  viaKeyboard?: boolean;
}

/** Asks a page to do one step. Text has already been filled in. */
export interface DoMessage { type: 'do'; step: PlanStep; value?: string; text?: string; row?: string }
export type DoReply = { ok: true; text?: string; href?: string } | { ok: false; missing: boolean; error: string };

export interface Task {
  id: string;
  name: string;
  sigs: string[];
  runs: Run[];
  createdAt: number;
  /** Not opened by the person yet. */
  isNew?: boolean;
  /** The person said this is not a task, so it is never offered again. */
  dismissed?: boolean;
  /** Fixed values the person confirmed. */
  values: Record<string, string>;
  /** Minutes after midnight, when it should run every day. */
  daily?: number;
  ran: number;
}

export type Wait = { kind: 'ask' | 'hand'; text: string; details?: [string, string][] };
/** A task being run. Kept in memory only, so it can hold real values. */
export interface Active {
  id: string; taskId: string; name: string; steps: PlanStep[]; values: Record<string, string>;
  i: number; tabs: Record<string, number>; passed?: boolean; wait?: Wait;
}
export type Overlay =
  | { kind: 'found'; taskId: string; name: string; count: number }
  | { kind: 'step'; runId: string; text: string; n: number; of: number }
  | { kind: 'wait'; runId: string; wait: Wait; n: number; of: number }
  | { kind: 'teach' }
  | { kind: 'done'; text: string };

export interface TaskView {
  id: string; name: string; isNew: boolean; count: number; ms: number; usual: number | null; daily: number | null; ran: number;
  steps: { title: string; ask: boolean }[];
  fields: { name: string; label: string; changes: boolean; value: string; last: string }[];
}
export interface Summary {
  paused: boolean; site: string | null; siteIgnored: boolean; teaching: boolean; noticed: number; reportUrl: string;
  tasks: TaskView[];
  active: { id: string; name: string; n: number; of: number; text: string; wait?: Wait } | null;
}
export type Log = RecordedEvent[];
export const DEFAULT_REPORT_URL = 'https://workflow-recorder.vercel.app';
