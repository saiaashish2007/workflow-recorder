/** A value the person typed or copied. The original text is never stored. */
export interface MaskedValue {
  /** Keyed hash of the exact text. The key stays in the extension. */
  fp: string;
  /** Keyed hash ignoring case, spacing and currency formatting. */
  loose: string;
  len: number;
  kind: 'number' | 'date' | 'email' | 'phone' | 'text' | 'empty';
}

export type Locator =
  | { by: 'testid'; value: string }
  | { by: 'role'; role: string; name: string }
  | { by: 'label'; value: string }
  | { by: 'placeholder'; value: string }
  | { by: 'css'; value: string };

export interface Target {
  tag: string;
  role?: string;
  /** Safe to show: a field label, button name or column heading. */
  label: string;
  locators: Locator[];
  /** Set when the element's own text is business data, such as a customer name. */
  text?: MaskedValue;
  /** Identifies the table row when the same control appears in every row. */
  row?: { value: MaskedValue; column: string };
  /** Place in a list of similar items, when the text itself is business data. 0 is the first. */
  pos?: number;
  /** origin + path of the iframe, when the element is inside one. */
  frame?: string;
}

export type EventKind =
  | 'navigate' | 'popup' | 'switch' | 'click' | 'fill' | 'select' | 'radio'
  | 'check' | 'upload' | 'enter' | 'submit' | 'copy' | 'paste';

export interface RecordedEvent {
  kind: EventKind;
  t: number;
  tab: string;
  origin: string;
  /** Path with record ids replaced by ":id". */
  path: string;
  target?: Target;
  value?: MaskedValue;
  pasted?: MaskedValue;
  startedAt?: number;
  checked?: boolean;
  secret?: boolean;
  wholeElement?: boolean;
  transition?: 'start' | 'direct' | 'back' | 'reload' | 'link';
  /** Present only when the address had ids or query values removed. */
  urlValue?: MaskedValue;
  method?: 'get' | 'post';
  search?: boolean;
  /** The click came from the keyboard, not a pointer. */
  viaKeyboard?: boolean;
  /** For popup: the tab that opened this one. */
  opener?: string;
}

export interface Run {
  id: string;
  startedAt: number;
  endedAt: number;
  events: RecordedEvent[];
}

export interface Bundle {
  format: 'workflow-recorder';
  version: 1;
  name: string;
  exportedAt: number;
  runs: Run[];
}

export function parseBundle(input: unknown): Bundle {
  const b = input as Bundle;
  if (!b || b.format !== 'workflow-recorder') throw new Error('This is not a Workflow Recorder file.');
  if (b.version !== 1) throw new Error(`This file uses version ${b.version}, which this report cannot read.`);
  if (typeof b.name !== 'string' || !Array.isArray(b.runs)) throw new Error('This recording file is damaged.');
  for (const r of b.runs) {
    if (!Array.isArray(r.events) || !Number.isFinite(r.startedAt) || !Number.isFinite(r.endedAt))
      throw new Error('This recording file is damaged.');
    for (const e of r.events)
      if (typeof e.kind !== 'string' || !Number.isFinite(e.t) || typeof e.origin !== 'string' || typeof e.path !== 'string')
        throw new Error('This recording file is damaged.');
  }
  if (!b.runs.some((r) => r.events.length)) throw new Error('This recording has no steps in it.');
  return b;
}
