import { clean, maskUrl, scrub } from '../../core/mask';
import type { EventKind, Locator } from '../../core/types';
import { generic } from '../../core/steps';
import { setupActor } from './actor';
import { setupOverlay } from './overlay';
import type { RawMessage, RawTarget } from './protocol';

declare global { interface Window { __workflowRecorder?: boolean } }

if (!window.__workflowRecorder) { window.__workflowRecorder = true; start(); }

function start() {
  // Unknown until the first answer; the background worker drops events when nothing is recording.
  let recording: boolean | undefined;
  const alive = () => !!chrome.runtime?.id;
  const update = async () => {
    const s = await chrome.storage.local.get({ paused: false, ignored: [] as string[] });
    recording = !s.paused && !(s.ignored as string[]).includes(location.hostname);
  };
  update().catch(() => {});
  chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && (c.paused || c.ignored)) void update(); });
  chrome.runtime.onMessage.addListener((m, _s, reply) => { if (m?.type === 'flush') { commitAll(); reply(true); } });

  const send = (kind: EventKind, rest: Partial<RawMessage> = {}) => {
    if (recording === false || !alive()) return;
    const msg: RawMessage = { type: 'event', kind, t: Date.now(), href: location.href, ...rest };
    chrome.runtime.sendMessage(msg).catch(() => {});
  };
  const on = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void, capture = true) =>
    window.addEventListener(type, (e) => { if (recording !== false && e.isTrusted) fn(e); }, capture);

  // ---------- reading the page ----------
  const TEXT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'number', 'password', 'date', 'time', 'datetime-local', 'month', 'week', 'color', 'range', '']);
  type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const isInput = (el: unknown): el is HTMLInputElement => el instanceof HTMLInputElement;
  const textOf = (el: Element) => clean((el as HTMLElement).innerText ?? el.textContent ?? '');

  function editable(el: Element | null): HTMLElement | null {
    if (!el) return null;
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return el;
    if (isInput(el)) return TEXT_TYPES.has(el.type) ? el : null;
    if (el instanceof HTMLElement && el.isContentEditable) {
      let root = el;
      while (root.parentElement?.isContentEditable) root = root.parentElement;
      return root;
    }
    return null;
  }

  function roleOf(el: Element): string | undefined {
    const r = el.getAttribute('role');
    if (r) return r.split(' ')[0];
    if (el instanceof HTMLAnchorElement) return el.href ? 'link' : undefined;
    if (el instanceof HTMLButtonElement) return 'button';
    if (el instanceof HTMLTextAreaElement) return 'textbox';
    if (el instanceof HTMLSelectElement) return el.multiple ? 'listbox' : 'combobox';
    if (isInput(el)) {
      if (['submit', 'button', 'reset', 'image'].includes(el.type)) return 'button';
      if (el.type === 'checkbox' || el.type === 'radio') return el.type;
      if (el.type === 'number') return 'spinbutton';
      if (el.type === 'search') return 'searchbox';
      if (['text', 'email', 'tel', 'url', ''].includes(el.type)) return 'textbox';
    }
    return undefined;
  }

  function labelText(el: Element): string {
    const ids = el.getAttribute('aria-labelledby');
    if (ids) {
      const t = clean(ids.split(/\s+/).map((id) => (el.getRootNode() as Document | ShadowRoot).getElementById?.(id)?.textContent ?? '').join(' '));
      if (t) return t;
    }
    const aria = el.getAttribute('aria-label');
    if (aria?.trim()) return clean(aria);
    const labels = (el as HTMLInputElement).labels;
    if (labels?.length) {
      const t = clean([...labels].map((l) => {
        const c = l.cloneNode(true) as HTMLElement;
        c.querySelectorAll('input,select,textarea,button').forEach((n) => n.remove());
        return c.textContent ?? '';
      }).join(' '));
      if (t) return t;
    }
    return '';
  }

  function nameOf(el: Element): string {
    const l = labelText(el);
    if (l) return l;
    if (isInput(el) && ['submit', 'button', 'reset'].includes(el.type)) return clean(el.value || (el.type === 'submit' ? 'Submit' : ''));
    if (!editable(el) && !(el instanceof HTMLSelectElement) && !isInput(el)) {
      const t = textOf(el);
      if (t) return t;
      const alt = el.querySelector('img[alt],svg[aria-label]');
      const a = alt?.getAttribute('alt') || alt?.getAttribute('aria-label');
      if (a) return clean(a);
    }
    return clean(el.getAttribute('title') ?? '');
  }

  const unstable = (s: string) => /[:«»\s]|\d{3,}|^(radix|headlessui|mui|react|ember|ext-)/i.test(s) || !s;
  const count = (el: Element, css: string) => { try { return (el.getRootNode() as Document | ShadowRoot).querySelectorAll(css).length; } catch { return 0; } };

  function cssPath(el: Element): string {
    const parts: string[] = [];
    for (let n: Element | null = el; n && n !== document.documentElement; n = n.parentElement) {
      if (n.id && !unstable(n.id) && count(n, `#${CSS.escape(n.id)}`) === 1) { parts.unshift(`#${CSS.escape(n.id)}`); break; }
      const tag = n.tagName.toLowerCase();
      if (n === document.body) { parts.unshift('body'); break; }
      const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n!.tagName) : [];
      parts.unshift(same.length > 1 || tag === 'tr' ? `${tag}:nth-of-type(${same.indexOf(n) + 1})` : tag);
    }
    return parts.join(' > ');
  }

  const ROWS = 'tr,[role=row]';
  function rowContext(el: Element): { row: Element; siblings: Element[] } | null {
    const row = el.closest(ROWS);
    if (!row?.parentElement) return null;
    const siblings = [...row.parentElement.children].filter((r) => r.matches(ROWS) && r.querySelector('td,[role=cell],[role=gridcell]'));
    return siblings.length ? { row, siblings } : null;
  }
  const cellsOf = (row: Element) => [...row.querySelectorAll('th,td,[role=cell],[role=gridcell],[role=rowheader]')];
  function columnOf(cell: Element, row: Element): string {
    const i = cellsOf(row).indexOf(cell);
    const table = row.closest('table,[role=table],[role=grid]');
    // Only a row made entirely of headings counts. In a details table the first row is data.
    const head = [...(table?.querySelectorAll(ROWS) ?? [])].find((r) =>
      (r.closest('thead') || r.querySelector('th,[role=columnheader]')) && !r.querySelector('td,[role=cell],[role=gridcell]'));
    const h = head && head !== row ? [...head.querySelectorAll('th,td,[role=columnheader]')][i] : null;
    return h ? scrub(textOf(h)) : '';
  }

  /** One of several links to different things, such as search results. Its text is data, not a fixed name. */
  function recordLink(el: Element): boolean {
    if (!(el instanceof HTMLAnchorElement) || !/^https?:/.test(el.href) || el.closest('nav,header,footer,aside,[role=navigation],[role=menu],[role=menubar],[role=tablist]')) return false;
    // Three or more links at the same kind of place, each going somewhere else, make a list.
    const peers = similar(generic(cssPath(el))).filter((x): x is HTMLAnchorElement => x instanceof HTMLAnchorElement);
    if (new Set(peers.map((x) => x.href)).size >= 3 && new Set(peers.map(textOf)).size >= 3) return true;
    const mine = maskUrl(el.href);
    if (!mine.masked) return false;
    return [...(el.getRootNode() as Document | ShadowRoot).querySelectorAll<HTMLAnchorElement>('a[href]')].some((x) => {
      if (x === el || x.href === el.href || !/^https?:/.test(x.href)) return false;
      const m = maskUrl(x.href);
      return m.masked && m.origin === mine.origin && m.path === mine.path;
    });
  }

  const visible = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  /** Everything visible at the same kind of place, such as each result in a list. */
  const similar = (css: string) => { try { return [...document.querySelectorAll(css)].filter(visible); } catch { return []; } };

  function describe(el: Element, click = false): RawTarget {
    const role = roleOf(el);
    const field = !!editable(el) || el instanceof HTMLSelectElement || isInput(el);
    const name = nameOf(el);
    const attr = (a: string) => el.getAttribute(a) ?? '';
    const locators: Locator[] = [];
    for (const a of ['data-testid', 'data-test', 'data-cy', 'data-qa'])
      if (attr(a) && !unstable(attr(a))) locators.push(a === 'data-testid' ? { by: 'testid', value: attr(a) } : { by: 'css', value: `[${a}="${CSS.escape(attr(a))}"]` });

    const ctx = click ? rowContext(el) : null;
    let isData = false;
    if (click && !(isInput(el))) {
      const generic = !role || ['option', 'row', 'cell', 'gridcell', 'treeitem', 'listitem'].includes(role);
      const repeated = !!ctx && ctx.siblings.some((r) => r !== ctx.row && [...r.querySelectorAll('a,button,[role]')].some((x) => roleOf(x) === role && nameOf(x) === name));
      isData = !!name && (generic || (!!ctx && !repeated && ctx.siblings.length > 1) || (role === 'link' && (scrub(name) !== name || recordLink(el))));
    }

    const target: RawTarget = { tag: el.tagName.toLowerCase(), role, label: '', locators, inFrame: window !== window.top };
    const placeholder = clean(attr('placeholder'));
    if (isData) {
      const cell = ctx ? cellsOf(ctx.row).find((c) => c.contains(el)) : undefined;
      target.rawText = name;
      const pos = similar(generic(cssPath(el))).indexOf(el);
      if (pos >= 0) target.pos = pos;
      target.label = (cell && ctx && columnOf(cell, ctx.row)) || (role === 'option' ? 'list option' : role ?? 'item');
    } else {
      target.label = scrub(name).slice(0, 80) || scrub(placeholder) || (field ? clean(attr('name')).replace(/[_-]+/g, ' ') : '') || (role ?? el.tagName.toLowerCase());
      if (name && scrub(name) === name && name.length <= 80) {
        if (role) locators.push({ by: 'role', role, name });
        if (field && labelText(el)) locators.push({ by: 'label', value: name });
      }
      if (placeholder && field) locators.push({ by: 'placeholder', value: placeholder });
    }
    if (field && attr('name') && !unstable(attr('name')) && !isData) {
      const css = `${el.tagName.toLowerCase()}[name="${CSS.escape(attr('name'))}"]`;
      if (count(el, css) === 1) locators.push({ by: 'css', value: css });
    }
    locators.push({ by: 'css', value: cssPath(el) });

    if (ctx && !isData && ctx.siblings.length > 1) {
      // Prefer the first cell that no other row shares.
      const mine = cellsOf(ctx.row).filter((c) => !c.contains(el) && textOf(c));
      const pick = mine.find((c) => {
        const i = cellsOf(ctx.row).indexOf(c);
        return ctx.siblings.every((r) => r === ctx.row || textOf(cellsOf(r)[i] ?? r) !== textOf(c));
      });
      if (pick) target.rawRow = { value: textOf(pick), column: columnOf(pick, ctx.row) || 'row' };
    }
    return target;
  }

  setupActor({ roleOf, nameOf, labelText, textOf, cellsOf, visible, similar, ROWS });
  if (window === window.top) setupOverlay();

  // ---------- fields ----------
  interface Pending { startedAt: number; lastAt: number; pasted?: string; edited: boolean }
  const pending = new Map<HTMLElement, Pending>();
  const saved = new WeakMap<HTMLElement, string>();
  const current = (el: HTMLElement) => ('value' in el ? String((el as Field).value) : (el.innerText ?? ''));
  const isSecret = (el: Element) =>
    (isInput(el) && el.type === 'password') || /cc-|one-time-code|password/.test(el.getAttribute('autocomplete') ?? '') ||
    /\b(cvv|cvc|ssn|social security|passcode|pin)\b/i.test(`${labelText(el)} ${el.getAttribute('name') ?? ''}`);

  function commit(el: HTMLElement) {
    const p = pending.get(el);
    if (!p) return;
    pending.delete(el);
    const secret = isSecret(el);
    const raw = current(el);
    saved.set(el, raw);
    send('fill', { t: p.lastAt, target: describe(el), startedAt: p.startedAt, secret: secret || undefined, rawValue: secret ? undefined : raw, rawPasted: secret ? undefined : p.pasted });
  }
  function commitAll() { for (const el of [...pending.keys()]) commit(el); }
  const source = (e: Event) => (e.composedPath()[0] instanceof Element ? (e.composedPath()[0] as Element) : null);

  on('input', (e) => {
    const el = editable(source(e));
    if (!el || el instanceof HTMLSelectElement) return;
    const p = pending.get(el) ?? { startedAt: Date.now(), lastAt: 0, edited: false };
    p.edited = true; p.lastAt = Date.now();
    pending.set(el, p);
  });
  on('change', (e) => {
    const el = source(e);
    if (el instanceof HTMLSelectElement) {
      send('select', { target: describe(el), rawValue: [...el.selectedOptions].map((o) => clean(o.label)).join(', ') });
    } else if (isInput(el) && el.type === 'checkbox') {
      send('check', { target: describe(el), checked: el.checked });
    } else if (isInput(el) && el.type === 'radio') {
      const target = describe(el);
      const group = el.closest('fieldset')?.querySelector('legend')?.textContent ?? el.closest('[role=radiogroup]')?.getAttribute('aria-label') ?? el.name.replace(/[_-]+/g, ' ');
      send('radio', { target: { ...target, label: scrub(group) || 'option', locators: [{ by: 'css', value: el.name ? `input[type="radio"][name="${CSS.escape(el.name)}"]` : 'input[type="radio"]' }] }, rawValue: nameOf(el) || el.value });
    } else if (isInput(el) && el.type === 'file') {
      send('upload', { target: describe(el), rawValue: [...(el.files ?? [])].map((f) => f.name).join(', ') });
    } else {
      const field = editable(el);
      // Browsers also report a change after Enter or blur, for text already recorded.
      if (field) { if (!pending.has(field) && saved.get(field) !== current(field)) pending.set(field, { startedAt: Date.now(), lastAt: Date.now(), edited: true }); commit(field); }
    }
  });
  on('focusout', (e) => { const el = editable(source(e)); if (el) commit(el); });
  window.addEventListener('pagehide', commitAll, true);
  window.addEventListener('blur', (e) => { if (e.target === window) commitAll(); });

  // ---------- actions ----------
  const INTERACTIVE = 'button,a[href],summary,input,select,textarea,label,[contenteditable=""],[contenteditable=true],[role=button],[role=link],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=tab],[role=option],[role=switch],[role=checkbox],[role=radio],[role=treeitem],[role=combobox],[onclick]';
  on('click', (e) => {
    const from = source(e);
    if (!from) return;
    let el = from.closest(INTERACTIVE);
    if (!el) {
      if (getComputedStyle(from).cursor !== 'pointer') return;
      el = from;
      while (el.parentElement && el.parentElement !== document.body && getComputedStyle(el.parentElement).cursor === 'pointer') el = el.parentElement;
      // A clickable table row is identified by its first distinct cell.
      if (el.matches(ROWS)) el = cellsOf(el).find((c) => textOf(c)) ?? el;
    }
    if (el instanceof HTMLLabelElement || el instanceof HTMLSelectElement || editable(el)) return;
    if (isInput(el) && !['submit', 'button', 'reset', 'image'].includes(el.type)) return;
    commitAll();
    send('click', { target: describe(el, true), viaKeyboard: e.detail === 0 || undefined });
  });
  on('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const el = source(e);
    if (!isInput(el) || !editable(el)) return;
    commit(el);
    send('enter', { target: describe(el) });
  });
  on('submit', (e) => {
    const form = e.target as HTMLFormElement;
    commitAll();
    const search = form.getAttribute('role') === 'search' || !!form.closest('search,[role=search]') || !!form.querySelector('input[type=search]');
    send('submit', { method: form.method === 'post' ? 'post' : 'get', search });
  });

  const onCopy = (e: ClipboardEvent) => {
    const active = document.activeElement;
    let raw = '', el: Element | null = null, whole = false;
    if ((isInput(active) || active instanceof HTMLTextAreaElement) && active.selectionStart !== null) {
      if (isSecret(active)) return;
      raw = active.value.slice(active.selectionStart ?? 0, active.selectionEnd ?? 0);
      el = active; whole = clean(raw) === clean(active.value);
    }
    if (!raw) {
      const sel = document.getSelection();
      raw = sel?.toString() ?? '';
      const n = sel?.anchorNode;
      el = n instanceof Element ? n : n?.parentElement ?? null;
      whole = !!el && clean(raw) === textOf(el);
    }
    // Apps that draw their own grid, such as spreadsheets, put the text here themselves.
    const custom = e.clipboardData?.getData('text/plain');
    if (custom && clean(custom) !== clean(raw)) { raw = custom; el = null; whole = false; }
    if (!clean(raw)) return;
    let target: RawTarget | undefined;
    if (el) {
      const cell = el.closest('td,th,[role=cell],[role=gridcell]');
      const ctx = cell && rowContext(cell);
      const field = isInput(el) || el instanceof HTMLTextAreaElement;
      let label = field ? describe(el).label : cell && ctx ? columnOf(cell, ctx.row) : '';
      if (!label && el.tagName === 'DD') label = scrub(textOf(el.previousElementSibling ?? el));
      if (!label && cell) { const th = cell.parentElement?.querySelector('th'); if (th && th !== cell) label = scrub(textOf(th)); }
      target = { tag: el.tagName.toLowerCase(), role: roleOf(el), label: label || 'text on the page', locators: [{ by: 'css', value: cssPath(el) }], inFrame: window !== window.top };
    }
    send('copy', { target, rawValue: raw, wholeElement: whole });
  };
  on('copy', onCopy, false);
  on('cut', onCopy, false);
  on('paste', (e) => {
    const raw = e.clipboardData?.getData('text/plain') ?? '';
    const el = editable(source(e)) ?? editable(document.activeElement);
    if (el && !(el instanceof HTMLSelectElement)) {
      const p = pending.get(el) ?? { startedAt: Date.now(), lastAt: 0, edited: false };
      p.pasted = raw; p.lastAt = Date.now();
      pending.set(el, p);
    } else if (clean(raw)) send('paste', { rawValue: raw, rawPasted: raw });
  });
}
