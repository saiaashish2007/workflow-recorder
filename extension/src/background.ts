import { maskUrl, maskValue, newSecret } from '../../core/mask';
import type { Bundle, MaskedValue, RecordedEvent, Target } from '../../core/types';
import { DEFAULT_REPORT_URL, type RawMessage, type RawTarget, type State, type StoredRun, type Workflow } from './protocol';

const store = chrome.storage.local;
const isWeb = (url?: string) => !!url && /^https?:/.test(url);

// Every change runs in order, so events are saved in the order they happened.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch((e) => console.error('Workflow Recorder:', e));
  return next;
}

async function state(): Promise<State> {
  const s = await store.get({ workflows: [], active: null, reportUrl: DEFAULT_REPORT_URL });
  return s as unknown as State;
}
async function activeRun(): Promise<{ run: StoredRun; wf: Workflow } | null> {
  const s = await state();
  if (!s.active) return null;
  const key = `run:${s.active.runId}`;
  const run = (await store.get(key))[key] as StoredRun | undefined;
  const wf = s.workflows.find((w) => w.id === s.active!.workflowId);
  return run && wf ? { run, wf } : null;
}
const save = (run: StoredRun) => store.set({ [`run:${run.id}`]: run });

async function place(wf: Workflow, url: string): Promise<{ origin: string; path: string; urlValue?: MaskedValue }> {
  const m = maskUrl(url);
  return { origin: m.origin, path: m.path, ...(m.masked && { urlValue: await maskValue(wf.secret, url) }) };
}

/** Gives a tab its short name, noting where it was when the person first used it. */
async function knowTab(run: StoredRun, wf: Workflow, tabId: number, url: string | undefined, t: number, typed = false): Promise<string | null> {
  const known = run.tabs[tabId];
  if (known) return known;
  if (!isWeb(url)) return null;
  const alias = `tab${Object.keys(run.tabs).length + 1}`;
  run.tabs[tabId] = alias;
  run.events.push({ kind: 'navigate', transition: typed ? 'direct' : 'start', t, tab: alias, ...(await place(wf, url!)) });
  return alias;
}

async function maskTarget(wf: Workflow, t: RawTarget, frame?: string): Promise<Target> {
  return {
    tag: t.tag, role: t.role, label: t.label, locators: t.locators, ...(frame && { frame }),
    ...(t.rawText && { text: await maskValue(wf.secret, t.rawText) }),
    ...(t.rawRow && { row: { column: t.rawRow.column, value: await maskValue(wf.secret, t.rawRow.value) } }),
  };
}

async function onEvent(m: RawMessage, tab: chrome.tabs.Tab) {
  const a = await activeRun();
  if (!a || tab.id === undefined || tab.incognito) return;
  const { run, wf } = a;
  if (m.t < run.startedAt) return;
  const alias = await knowTab(run, wf, tab.id, tab.url, m.t);
  if (!alias) return;
  const page = maskUrl(isWeb(tab.url) && m.target?.inFrame ? tab.url! : isWeb(m.href) ? m.href : tab.url!);
  const frame = m.target?.inFrame && isWeb(m.href) ? maskUrl(m.href) : undefined;
  const e: RecordedEvent = { kind: m.kind, t: m.t, tab: alias, origin: page.origin, path: page.path };
  if (m.target) e.target = await maskTarget(wf, m.target, frame && frame.origin + frame.path);
  if (m.rawValue !== undefined) e.value = await maskValue(wf.secret, m.rawValue);
  if (m.rawPasted) e.pasted = await maskValue(wf.secret, m.rawPasted);
  for (const k of ['startedAt', 'checked', 'secret', 'wholeElement', 'method', 'search', 'viaKeyboard'] as const)
    if (m[k] !== undefined) (e as unknown as Record<string, unknown>)[k] = m[k];
  run.events.push(e);
  await save(run);
}

type Nav = chrome.webNavigation.WebNavigationTransitionCallbackDetails;
chrome.webNavigation.onCommitted.addListener((d) => { if (d.frameId === 0 && isWeb(d.url)) void serial(() => onNavigate(d)); });
chrome.webNavigation.onHistoryStateUpdated.addListener((d) => { if (d.frameId === 0 && isWeb(d.url)) void serial(() => onNavigate(d, true)); });
async function onNavigate(d: Nav, spa = false) {
  const a = await activeRun();
  if (!a) return;
  const { run, wf } = a;
  const typed = ['typed', 'generated', 'auto_bookmark', 'keyword', 'start_page'].includes(d.transitionType);
  if (!run.tabs[d.tabId]) {
    const tab = await chrome.tabs.get(d.tabId).catch(() => null);
    if (!tab?.active || tab.incognito) return;
    await knowTab(run, wf, d.tabId, d.url, Math.round(d.timeStamp), typed);
    await save(run);
    return;
  }
  const q = d.transitionQualifiers ?? [];
  const transition = q.includes('forward_back') ? 'back' : d.transitionType === 'reload' ? 'reload' : !spa && (typed || q.includes('from_address_bar')) ? 'direct' : 'link';
  run.events.push({ kind: 'navigate', transition, t: Math.round(d.timeStamp), tab: run.tabs[d.tabId], ...(await place(wf, d.url)) });
  await save(run);
}
chrome.webNavigation.onCreatedNavigationTarget.addListener((d) => void serial(async () => {
  const a = await activeRun();
  const opener = a?.run.tabs[d.sourceTabId];
  if (!a || !opener || !isWeb(d.url)) return;
  // Chrome may announce the tab as active before saying what opened it.
  const known = a.run.tabs[d.tabId];
  if (known) a.run.events = a.run.events.filter((e) => !(e.tab === known && e.transition === 'start'));
  const alias = known ?? `tab${Object.keys(a.run.tabs).length + 1}`;
  a.run.tabs[d.tabId] = alias;
  a.run.events.push({ kind: 'popup', t: Math.round(d.timeStamp), tab: alias, opener, ...(await place(a.wf, d.url)) });
  await save(a.run);
}));
chrome.tabs.onActivated.addListener((i) => {
  const t = Date.now();
  void serial(async () => {
    const a = await activeRun();
    if (!a) return;
    const tab = await chrome.tabs.get(i.tabId).catch(() => null);
    if (!tab || !isWeb(tab.url) || tab.incognito) return;
    const known = !!a.run.tabs[i.tabId];
    const alias = await knowTab(a.run, a.wf, i.tabId, tab.url, t);
    if (known && alias) {
      const m = maskUrl(tab.url!);
      a.run.events.push({ kind: 'switch', t, tab: alias, origin: m.origin, path: m.path });
    }
    await save(a.run);
  });
});

async function badge() {
  const s = await state();
  await chrome.action.setBadgeBackgroundColor({ color: '#c23b22' });
  await chrome.action.setBadgeText({ text: s.active ? 'REC' : '' });
}

async function injectEverywhere() {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  await Promise.all(tabs.map((t) => t.id && !t.discarded
    ? chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ['content.js'] }).catch(() => {}) : null));
}

async function begin(workflowId: string) {
  const run: StoredRun = { id: crypto.randomUUID(), workflowId, startedAt: Date.now(), tabs: {}, events: [] };
  const wf = (await state()).workflows.find((w) => w.id === workflowId);
  if (!wf) throw new Error('That workflow no longer exists.');
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id !== undefined && !tab.incognito) await knowTab(run, wf, tab.id, tab.url, run.startedAt);
  await save(run);
  await store.set({ active: { workflowId, runId: run.id } });
  await badge();
}

/** Asks pages for any half-typed field before the run closes. Runs outside the queue. */
async function flush() {
  const tabs = await chrome.tabs.query({ active: true });
  await Promise.all(tabs.map((t) => t.id && isWeb(t.url) ? Promise.race([chrome.tabs.sendMessage(t.id, { type: 'flush' }).catch(() => {}), new Promise((r) => setTimeout(r, 400))]) : null));
}
/** Returns false when there was nothing worth keeping. */
async function end(keep: boolean, interrupted = false): Promise<boolean> {
  const s = await state();
  if (!s.active) return true;
  const key = `run:${s.active.runId}`;
  const run = (await store.get(key))[key] as StoredRun | undefined;
  // Going somewhere counts. Only having a page open when recording began does not.
  const useful = run?.events.some((e) => !(e.kind === 'switch' || e.kind === 'popup' || (e.kind === 'navigate' && e.transition === 'start')));
  if (run && keep && useful) await save({ ...run, endedAt: interrupted ? run.events.at(-1)!.t : Date.now() });
  else await store.remove(key);
  await store.set({ active: null });
  await badge();
  return !!useful;
}

async function runsOf(workflowId: string): Promise<StoredRun[]> {
  const all = await store.get(null);
  return Object.entries(all).filter(([k]) => k.startsWith('run:')).map(([, v]) => v as StoredRun)
    .filter((r) => r.workflowId === workflowId && r.endedAt).sort((a, b) => a.startedAt - b.startedAt);
}
async function bundle(workflowId: string): Promise<Bundle> {
  const wf = (await state()).workflows.find((w) => w.id === workflowId);
  if (!wf) throw new Error('That workflow no longer exists.');
  return {
    format: 'workflow-recorder', version: 1, name: wf.name, exportedAt: Date.now(),
    runs: (await runsOf(workflowId)).map((r) => ({ id: r.id, startedAt: r.startedAt, endedAt: r.endedAt!, events: r.events })),
  };
}

async function openReport(workflowId: string) {
  const data = await bundle(workflowId);
  const { reportUrl } = await state();
  const tab = await chrome.tabs.create({ url: reportUrl });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(done); reject(new Error('The report page did not load.')); }, 20_000);
    const finish = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(done); resolve(); };
    const done = (id: number, c: { status?: string }) => { if (id === tab.id && c.status === 'complete') finish(); };
    chrome.tabs.onUpdated.addListener(done);
    void chrome.tabs.get(tab.id!).then((t) => { if (t.status === 'complete') finish(); });
  });
  // Repeats until the page confirms, because it may still be starting up.
  await chrome.scripting.executeScript({
    target: { tabId: tab.id! }, args: [data as unknown as Record<string, unknown>],
    func: (d) => {
      let tries = 0;
      const timer = setInterval(() => { if (++tries > 40) clearInterval(timer); else window.postMessage({ type: 'workflow-recorder:data', data: d }, location.origin); }, 250);
      window.addEventListener('message', (e) => { if (e.source === window && e.data?.type === 'workflow-recorder:received') clearInterval(timer); });
    },
  });
}

type Command =
  | { type: 'start'; name?: string; workflowId?: string } | { type: 'next' } | { type: 'finish' } | { type: 'discard' }
  | { type: 'summary' } | { type: 'export'; workflowId: string } | { type: 'report'; workflowId: string }
  | { type: 'delete'; workflowId: string } | { type: 'deleteLast'; workflowId: string } | { type: 'reportUrl'; url: string };

async function command(c: Command): Promise<unknown> {
  switch (c.type) {
    case 'start': {
      await injectEverywhere();
      return serial(async () => {
        const s = await state();
        if (s.active) throw new Error('A recording is already running.');
        let id = c.workflowId;
        if (!id) {
          const wf: Workflow = { id: crypto.randomUUID(), name: c.name?.trim() || 'Untitled workflow', secret: newSecret(), createdAt: Date.now() };
          await store.set({ workflows: [wf, ...s.workflows] });
          id = wf.id;
        }
        await begin(id);
      });
    }
    case 'next': await flush(); return serial(async () => { const s = await state(); if (!s.active) return; const id = s.active.workflowId; await end(true); await begin(id); });
    case 'finish': await flush(); return serial(() => end(true));
    case 'discard': return serial(() => end(false));
    case 'summary': return serial(async () => {
      const s = await state();
      const a = await activeRun();
      return {
        reportUrl: s.reportUrl,
        active: a ? { name: a.wf.name, startedAt: a.run.startedAt, events: a.run.events.length, done: (await runsOf(a.wf.id)).length } : null,
        workflows: await Promise.all(s.workflows.map(async (w) => ({ id: w.id, name: w.name, runs: (await runsOf(w.id)).length }))),
      };
    });
    case 'export': return serial(() => bundle(c.workflowId));
    case 'report': return openReport(c.workflowId);
    case 'deleteLast': return serial(async () => { const last = (await runsOf(c.workflowId)).at(-1); if (last) await store.remove(`run:${last.id}`); });
    case 'delete': return serial(async () => {
      const s = await state();
      if (s.active?.workflowId === c.workflowId) await end(false);
      const all = await store.get(null);
      await store.remove(Object.entries(all).filter(([k, v]) => k.startsWith('run:') && (v as StoredRun).workflowId === c.workflowId).map(([k]) => k));
      await store.set({ workflows: s.workflows.filter((w) => w.id !== c.workflowId) });
    });
    case 'reportUrl': {
      const u = new URL(c.url);
      if (!isWeb(u.href)) throw new Error('Use an address that starts with http or https.');
      return store.set({ reportUrl: u.href });
    }
  }
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (m?.type === 'event') {
    if (sender.tab) void serial(() => onEvent(m, sender.tab!));
    return;
  }
  // Only the extension's own pages may start, stop or export.
  if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  command(m).then((data) => reply({ ok: true, data }), (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }));
  return true;
});
chrome.commands.onCommand.addListener((c) => {
  if (c === 'next-item') void command({ type: 'next' });
  if (c === 'finish') void command({ type: 'finish' });
});
chrome.runtime.onInstalled.addListener(() => void badge());
chrome.runtime.onStartup.addListener(() => void serial(() => end(true, true)));
