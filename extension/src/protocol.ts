import type { EventKind, Locator } from '../../core/types';

/** What the page sends to the background worker. Raw text stops there and is never saved. */
export interface RawTarget {
  tag: string; role?: string; label: string; locators: Locator[];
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

export interface Workflow { id: string; name: string; secret: string; createdAt: number }
export interface StoredRun {
  id: string; workflowId: string; startedAt: number; endedAt?: number;
  tabs: Record<string, string>; events: import('../../core/types').RecordedEvent[];
}
export interface State { workflows: Workflow[]; active: { workflowId: string; runId: string } | null; reportUrl: string }
export const DEFAULT_REPORT_URL = 'https://workflow-recorder.vercel.app';
