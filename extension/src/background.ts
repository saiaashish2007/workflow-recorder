import { findTasks, nameOf, cut, similarity, usualTime } from '../../core/detect';
import { maskUrl, maskValue, newSecret } from '../../core/mask';
import { makePlan, type PlanStep } from '../../core/plan';
import { buildSteps } from '../../core/steps';
import type { Bundle, MaskedValue, RecordedEvent, Target } from '../../core/types';
import { DEFAULT_REPORT_URL, type Active, type DoMessage, type DoReply, type Log, type Overlay, type RawMessage, type RawTarget, type Summary, type Task, type Wait } from './protocol';

const store = chrome.storage.local;
/** Memory only: Chrome clears it when it closes and never writes it to disk. */
const memory = chrome.storage.session;
const isWeb = (url?: string) => !!url && /^https?:/.test(url);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const KEEP_EVENTS = 5000, KEEP_DAYS = 14, KEEP_VALUES = 600;

// Every change runs in order, so events are saved in the order they happened.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch((e) => console.error('Workflow Recorder:', e));
  return next;
}
const one = async <T>(area: chrome.storage.StorageArea, key: string, fallback: T): Promise<T> => ((await area.get(key))[key] as T | undefined) ?? fallback;

// ---------------------------------------------------------------- what is kept

let log: Log | undefined, values: Record<string, string> | undefined, tabNames: Record<string, string> | undefined, key: string | undefined;
let writing: ReturnType<typeof setTimeout> | undefined;
async function load() {
  log ??= await one<Log>(store, 'log', []);
  values ??= await one<Record<string, string>>(memory, 'values', {});
  tabNames ??= await one<Record<string, string>>(memory, 'tabs', {});
  if (!key) { key = await one<string>(store, 'key', ''); if (!key) { key = newSecret(); await store.set({ key }); } }
}
async function write() {
  clearTimeout(writing); writing = undefined;
  if (!log) return;
  const since = Date.now() - KEEP_DAYS * 86_400_000;
  log = log.filter((e) => e.t > since).slice(-KEEP_EVENTS);
  values = Object.fromEntries(Object.entries(values!).slice(-KEEP_VALUES));
  await Promise.all([store.set({ log }), memory.set({ values, tabs: tabNames })]);
}
function changed() {
  writing ??= setTimeout(() => void serial(write), 400);
  clearTimeout(looking);
  looking = setTimeout(() => void serial(look), 1500);
}
let looking: ReturnType<typeof setTimeout> | undefined;

async function hide(raw: string): Promise<MaskedValue> {
  const v = await maskValue(key!, raw);
  const text = raw.replace(/\s+/g, ' ').trim();
  if (text && text.length < 2000) { delete values![v.fp]; values![v.fp] = text; }
  return v;
}
async function place(url: string) {
  const m = maskUrl(url);
  return { origin: m.origin, path: m.path, ...(m.masked && { urlValue: await hide(url) }) };
}

// ---------------------------------------------------------------- watching

const watching = async (url?: string) => {
  const s = await store.get({ paused: false, ignored: [] as string[] });
  return isWeb(url) && !s.paused && !(s.ignored as string[]).includes(new URL(url!).hostname);
};
const running = () => one<Active | null>(memory, 'run', null);
/** Pages the extension is working in are not the person's own work. */
const mine = async (tabId: number) => Object.values((await running())?.tabs ?? {}).includes(tabId);

/** Gives a tab a short name, noting where it was when the person first used it. */
async function knowTab(tabId: number, url: string | undefined, t: number, typed = false): Promise<string | null> {
  const known = tabNames![tabId];
  if (known) return known;
  if (!isWeb(url)) return null;
  const name = crypto.randomUUID().slice(0, 8);
  tabNames![tabId] = name;
  log!.push({ kind: 'navigate', transition: typed ? 'direct' : 'start', t, tab: name, ...(await place(url!)) });
  return name;
}
async function maskTarget(t: RawTarget, frame?: string): Promise<Target> {
  return {
    tag: t.tag, role: t.role, label: t.label, locators: t.locators, ...(t.pos !== undefined && { pos: t.pos }), ...(frame && { frame }),
    ...(t.rawText && { text: await hide(t.rawText) }),
    ...(t.rawRow && { row: { column: t.rawRow.column, value: await hide(t.rawRow.value) } }),
  };
}
async function onEvent(m: RawMessage, tab: chrome.tabs.Tab) {
  if (tab.id === undefined || tab.incognito || !(await watching(tab.url)) || (await mine(tab.id))) return;
  await load();
  const name = await knowTab(tab.id, tab.url, m.t);
  if (!name) return;
  const page = maskUrl(m.target?.inFrame ? tab.url! : isWeb(m.href) ? m.href : tab.url!);
  const frame = m.target?.inFrame && isWeb(m.href) ? maskUrl(m.href) : undefined;
  const e: RecordedEvent = { kind: m.kind, t: m.t, tab: name, origin: page.origin, path: page.path };
  if (m.target) e.target = await maskTarget(m.target, frame && frame.origin + frame.path);
  if (m.rawValue !== undefined) e.value = await hide(m.rawValue);
  if (m.rawPasted) e.pasted = await hide(m.rawPasted);
  for (const k of ['startedAt', 'checked', 'secret', 'wholeElement', 'method', 'search', 'viaKeyboard'] as const)
    if (m[k] !== undefined) (e as unknown as Record<string, unknown>)[k] = m[k];
  log!.push(e);
  changed();
}

type Nav = chrome.webNavigation.WebNavigationTransitionCallbackDetails;
chrome.webNavigation.onCommitted.addListener((d) => { if (d.frameId === 0 && isWeb(d.url)) void serial(() => onNavigate(d)); });
chrome.webNavigation.onHistoryStateUpdated.addListener((d) => { if (d.frameId === 0 && isWeb(d.url)) void serial(() => onNavigate(d, true)); });
async function onNavigate(d: Nav, spa = false) {
  if (!(await watching(d.url)) || (await mine(d.tabId))) return;
  await load();
  const typed = ['typed', 'generated', 'auto_bookmark', 'keyword', 'start_page'].includes(d.transitionType);
  const t = Math.round(d.timeStamp);
  if (!tabNames![d.tabId]) {
    const tab = await chrome.tabs.get(d.tabId).catch(() => null);
    if (!tab?.active || tab.incognito) return;
    await knowTab(d.tabId, d.url, t, typed);
  } else {
    const q = d.transitionQualifiers ?? [];
    const transition = q.includes('forward_back') ? 'back' : d.transitionType === 'reload' ? 'reload' : !spa && (typed || q.includes('from_address_bar')) ? 'direct' : 'link';
    log!.push({ kind: 'navigate', transition, t, tab: tabNames![d.tabId], ...(await place(d.url)) });
  }
  changed();
}
chrome.webNavigation.onCreatedNavigationTarget.addListener((d) => void serial(async () => {
  if (!(await watching(d.url)) || (await mine(d.sourceTabId))) return;
  await load();
  const opener = tabNames![d.sourceTabId];
  if (!opener) return;
  // Chrome may announce the tab as active before saying what opened it.
  const known = tabNames![d.tabId];
  if (known) log = log!.filter((e) => !(e.tab === known && e.transition === 'start'));
  const name = known ?? crypto.randomUUID().slice(0, 8);
  tabNames![d.tabId] = name;
  log!.push({ kind: 'popup', t: Math.round(d.timeStamp), tab: name, opener, ...(await place(d.url)) });
  changed();
}));
chrome.tabs.onRemoved.addListener((id) => void serial(async () => { await load(); delete tabNames![id]; }));

// ---------------------------------------------------------------- noticing

const tasks = () => one<Task[]>(store, 'tasks', []);
const saveTasks = (t: Task[]) => store.set({ tasks: t });
async function badge() {
  const n = (await tasks()).filter((t) => t.isNew && !t.dismissed).length;
  const paused = await one(store, 'paused', false);
  await chrome.action.setBadgeBackgroundColor({ color: paused ? '#8a8a8a' : '#ff5a1f' });
  await chrome.action.setBadgeTextColor({ color: '#ffffff' });
  await chrome.action.setBadgeText({ text: paused ? 'off' : n ? String(n) : '' });
}

/** Looks for new repeats, and adds to the ones already known. */
async function look() {
  await load();
  if (await one(memory, 'teaching', 0)) return;
  const all = await tasks();
  let fresh: Task | undefined;
  for (const f of findTasks(log!)) {
    const same = all.find((t) => similarity(t.sigs, f.sigs) >= 0.6);
    if (same) {
      if (same.dismissed) continue;
      const have = new Set(same.runs.map((r) => r.id));
      same.runs = [...same.runs, ...f.runs.filter((r) => !have.has(r.id))].sort((a, b) => a.startedAt - b.startedAt).slice(-10);
      if (same.runs.length > 2) same.sigs = f.sigs;
      continue;
    }
    fresh = { id: crypto.randomUUID(), name: f.name, sigs: f.sigs, runs: f.runs, createdAt: Date.now(), isNew: true, values: {}, ran: 0 };
    all.unshift(fresh);
  }
  await saveTasks(all);
  await badge();
  if (fresh && !(await running())) {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id && isWeb(tab.url)) await overlay(tab.id, { kind: 'found', taskId: fresh.id, name: fresh.name, count: fresh.runs.length });
  }
}
const overlay = (tabId: number, o: Overlay | null) => chrome.tabs.sendMessage(tabId, { type: 'overlay', overlay: o }, { frameId: 0 }).catch(() => {});

async function injectEverywhere() {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  await Promise.all(tabs.map((t) => t.id && !t.discarded
    ? chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ['content.js'] }).catch(() => {}) : null));
}
async function openPopup(windowId?: number) {
  try { await chrome.action.openPopup(windowId === undefined ? {} : { windowId }); }
  catch { await chrome.tabs.create({ url: chrome.runtime.getURL('popup.html?tab') }); }
}

// ---------------------------------------------------------------- teaching

async function teach() {
  await serial(async () => { await load(); await write(); await memory.set({ teaching: Date.now() }); });
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id && isWeb(tab.url)) await overlay(tab.id, { kind: 'teach' });
}
async function taught(): Promise<string | null> {
  // Ask pages for any half-typed field first.
  const tabs = await chrome.tabs.query({ active: true });
  await Promise.all(tabs.map((t) => t.id && isWeb(t.url) ? Promise.race([chrome.tabs.sendMessage(t.id, { type: 'flush' }).catch(() => {}), sleep(400)]) : null));
  return serial(async () => {
    await load();
    const from = await one(memory, 'teaching', 0);
    await memory.remove('teaching');
    const events = log!.filter((e) => e.t >= from).sort((a, b) => a.t - b.t);
    if (!from || !events.length) return null;
    const run = cut(events, events[0].t, events[events.length - 1].t);
    const steps = buildSteps(run);
    if (!steps.length) return null;
    const task: Task = { id: crypto.randomUUID(), name: nameOf(steps), sigs: steps.map((s) => s.sig), runs: [{ ...run, startedAt: from }], createdAt: Date.now(), isNew: true, values: {}, ran: 0 };
    await saveTasks([task, ...(await tasks()).filter((t) => !(t.dismissed && similarity(t.sigs, task.sigs) >= 0.6))]);
    await badge();
    return task.id;
  });
}

// ---------------------------------------------------------------- doing

let busy = false;
const putRun = (r: Active | null) => (r ? memory.set({ run: r }) : memory.remove('run'));
/** True while this run has not been stopped or replaced. */
const current = async (id: string) => (await running())?.id === id;

async function start(taskId: string, given: Record<string, string> = {}) {
  if (await running()) throw new Error('Another task is running. Stop it first.');
  const all = await tasks(), task = all.find((t) => t.id === taskId);
  if (!task) throw new Error('That task no longer exists.');
  await load();
  const plan = makePlan(task.name, task.runs);
  const v: Record<string, string> = {};
  for (const f of plan.fields) {
    const x = given[f.name]?.trim() || (f.changes ? '' : task.values[f.name] ?? values![f.fp ?? ''] ?? '');
    if (x) v[f.name] = x;
    // Fixed values are remembered so they are only asked for once.
    if (x && !f.changes) task.values[f.name] = x;
  }
  task.isNew = false;
  await saveTasks(all);
  await badge();
  await putRun({ id: crypto.randomUUID(), taskId, name: task.name, steps: plan.steps, values: v, i: 0, tabs: {} });
  void go();
}

async function pause(r: Active, wait: Wait) {
  r.wait = wait;
  await putRun(r);
  const tab = r.tabs[r.steps[r.i].tab] ?? Object.values(r.tabs)[0];
  if (tab === undefined) return;
  await chrome.tabs.update(tab, { active: true }).catch(() => {});
  await overlay(tab, { kind: 'wait', runId: r.id, wait, n: r.i + 1, of: r.steps.length });
}

/** Works through the steps until one needs the person. Everything it needs is saved, so it can pick up again later. */
async function go() {
  if (busy) return;
  busy = true;
  try {
    for (;;) {
      const r = await running();
      if (!r || r.wait) return;
      const s = r.steps[r.i];
      if (!s) { await finish(r); return; }
      const missing = [s.value, s.text, s.row].some((n) => n && !r.values[n]) && s.kind !== 'copy';
      if (s.secret || missing || s.kind === 'paste' || s.kind === 'upload') {
        await pause(r, { kind: 'hand', text: `${s.title}${s.secret ? '. I never store this' : ''}.` });
        return;
      }
      if (s.ask && !r.passed) {
        await pause(r, { kind: 'ask', text: `${s.title} on ${new URL((await chrome.tabs.get(r.tabs[s.tab])).url!).hostname}`, details: Object.entries(r.values).map(([k, v]) => [k.replace(/_/g, ' '), v]) });
        return;
      }
      if (r.tabs[s.tab] !== undefined) await overlay(r.tabs[s.tab], { kind: 'step', runId: r.id, text: s.title, n: r.i + 1, of: r.steps.length });
      let problem = '';
      try { await perform(r, s); } catch (e) { problem = (e as Error).message; }
      if (!(await current(r.id))) return;
      if (problem) {
        await pause(r, { kind: 'hand', text: s.ask ? `I’m not sure “${s.title}” worked. ${problem} Check the page, and finish this step yourself if needed.` : `${s.title}. I couldn’t do it: ${problem}` });
        return;
      }
      r.i++; r.passed = false;
      await putRun(r);
      await sleep(150);
    }
  } finally { busy = false; }
}

async function answer(runId: string, a: 'go' | 'stop') {
  const r = await running();
  if (!r || r.id !== runId) return;
  if (a === 'stop') {
    await putRun(null);
    for (const t of Object.values(r.tabs)) await overlay(t, null);
    return;
  }
  if (!r.wait) return;
  if (r.wait.kind === 'ask') r.passed = true;
  else { r.i++; r.passed = false; }
  delete r.wait;
  await putRun(r);
  void go();
}

async function finish(r: Active) {
  await serial(async () => { const all = await tasks(), t = all.find((x) => x.id === r.taskId); if (t) { t.ran++; await saveTasks(all); } });
  const last = r.tabs[r.steps[r.steps.length - 1].tab];
  await putRun(null);
  for (const t of Object.values(r.tabs)) await overlay(t, null);
  if (last !== undefined) await overlay(last, { kind: 'done', text: r.name });
}

async function loaded(tabId: number) {
  for (let n = 0; n < 80; n++) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error('The tab was closed.');
    if (t.status === 'complete') return;
    await sleep(250);
  }
}
async function perform(r: Active, s: PlanStep) {
  if (s.kind === 'open') {
    const url = (s.value && r.values[s.value]) || s.url!;
    if (r.tabs[s.tab] === undefined) { r.tabs[s.tab] = (await chrome.tabs.create({ url: 'about:blank' })).id!; await putRun(r); }
    await chrome.tabs.update(r.tabs[s.tab], { url, active: true });
    await sleep(150);
    await loaded(r.tabs[s.tab]);
    return;
  }
  const tabId = r.tabs[s.tab];
  if (tabId === undefined) throw new Error('Its tab never opened.');
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw new Error('The tab was closed.');
  if (!tab.active) { await chrome.tabs.update(tabId, { active: true }); await sleep(150); }
  if (s.kind === 'back') { await chrome.tabs.goBack(tabId); await sleep(200); await loaded(tabId); return; }

  const before = new Set((await chrome.tabs.query({})).map((t) => t.id));
  const msg: DoMessage = { type: 'do', step: s, value: s.value && s.kind !== 'copy' ? r.values[s.value] : undefined, text: s.text && r.values[s.text], row: s.row && r.values[s.row] };
  let reply: DoReply | undefined;
  for (const end = Date.now() + 12_000; Date.now() < end; await sleep(250)) {
    if (!(await current(r.id))) return;
    let frameId = 0;
    if (s.frame) {
      const f = (await chrome.webNavigation.getAllFrames({ tabId }))?.find((x) => { if (!isWeb(x.url)) return false; const m = maskUrl(x.url); return m.origin + m.path === s.frame; });
      if (!f) continue;
      frameId = f.frameId;
    }
    // A page that closes the channel mid-click has usually just moved on, so that is not retried.
    let sent = true;
    reply = await chrome.tabs.sendMessage(tabId, msg, { frameId }).catch((e): DoReply | undefined => {
      if (/Receiving end does not exist|Could not establish/.test(String(e))) { sent = false; return undefined; }
      return { ok: true };
    });
    if (!sent) continue;
    if (reply?.ok || (reply && !reply.missing)) break;
  }
  if (!reply) throw new Error('The page did not respond.');
  if (!reply.ok) throw new Error(reply.error);
  if (s.kind === 'copy') { if (!reply.text) throw new Error('There was nothing to copy.'); r.values[s.value!] = reply.text; return; }
  let landed = tabId;
  if (reply.href) landed = (await chrome.tabs.create({ url: reply.href, openerTabId: tabId })).id!;
  if (s.opensTab) {
    for (let n = 0; n < 40 && landed === tabId; n++) { landed = (await chrome.tabs.query({})).find((t) => !before.has(t.id) && t.openerTabId === tabId)?.id ?? tabId; if (landed === tabId) await sleep(150); }
    if (landed === tabId) throw new Error('The new tab did not open.');
    r.tabs[s.opensTab] = landed;
    await putRun(r);
  }
  if (s.leadsTo) {
    for (let n = 0; ; n++) {
      const u = (await chrome.tabs.get(landed)).url;
      if (isWeb(u)) { const m = maskUrl(u!); if (m.origin + m.path === s.leadsTo) break; }
      if (n > 48) throw new Error('It did not lead to the usual page.');
      await sleep(250);
    }
    await loaded(landed);
  } else if (s.ask) { await sleep(600); await loaded(landed); }
}
chrome.tabs.onRemoved.addListener(async (id) => {
  const r = await running();
  // Closing the page the person was asked about means stop.
  if (r?.wait && r.tabs[r.steps[r.i].tab] === id) await putRun(null);
});

/** Chrome can stop the extension at any moment. Pick up where it was, but never repeat a step that saves. */
async function recover() {
  const r = await running();
  if (!r || r.wait) return;
  if (r.passed) await pause(r, { kind: 'hand', text: `I was interrupted during “${r.steps[r.i].title}”. Check whether it worked, and finish it yourself if needed.` });
  else await go();
}
void recover();

// ---------------------------------------------------------------- every day

async function setDaily(taskId: string, minutes: number | null) {
  const all = await tasks(), t = all.find((x) => x.id === taskId);
  if (!t) return;
  if (minutes === null) { delete t.daily; await chrome.alarms.clear(`daily:${taskId}`); }
  else { t.daily = minutes; await alarm(t); }
  await saveTasks(all);
}
async function alarm(t: Task) {
  const at = new Date(); at.setHours(0, t.daily!, 0, 0);
  if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1);
  await chrome.alarms.create(`daily:${t.id}`, { when: at.getTime() });
}
chrome.alarms.onAlarm.addListener(async (a) => {
  const t = (await tasks()).find((x) => `daily:${x.id}` === a.name);
  if (!t || t.daily === undefined) return;
  await alarm(t); // Set again each day, so clock changes do not shift it.
  // If Chrome was closed at the time, do not surprise the person hours later.
  if (Date.now() - a.scheduledTime < 30 * 60_000) await start(t.id).catch(() => {});
});

// ---------------------------------------------------------------- the popup and report

async function bundle(taskId: string): Promise<Bundle> {
  const t = (await tasks()).find((x) => x.id === taskId);
  if (!t) throw new Error('That task no longer exists.');
  return { format: 'workflow-recorder', version: 1, name: t.name, exportedAt: Date.now(), runs: t.runs };
}
async function openReport(taskId: string) {
  const data = await bundle(taskId);
  const tab = await chrome.tabs.create({ url: await one(store, 'reportUrl', DEFAULT_REPORT_URL) });
  await sleep(100);
  await loaded(tab.id!);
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
async function summary(): Promise<Summary> {
  await load();
  const s = await store.get({ paused: false, ignored: [] as string[], reportUrl: DEFAULT_REPORT_URL });
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const site = isWeb(tab?.url) ? new URL(tab.url!).hostname : null;
  const r = await running();
  const today = new Date().toDateString();
  return {
    paused: s.paused as boolean, site, siteIgnored: !!site && (s.ignored as string[]).includes(site), reportUrl: s.reportUrl as string,
    teaching: !!(await one(memory, 'teaching', 0)),
    noticed: log!.filter((e) => new Date(e.t).toDateString() === today && !['switch', 'submit', 'popup'].includes(e.kind)).length,
    tasks: (await tasks()).filter((t) => !t.dismissed).map((t) => {
      const p = makePlan(t.name, t.runs);
      return {
        id: t.id, name: t.name, isNew: !!t.isNew, count: t.runs.length, ms: p.ms, usual: usualTime(t.runs.map((x) => x.startedAt)), daily: t.daily ?? null, ran: t.ran,
        steps: p.steps.map((x) => ({ title: x.title, ask: x.ask })),
        fields: p.fields.map((f) => { const last = values![f.fp ?? ''] ?? ''; return { name: f.name, label: f.label, changes: f.changes, value: f.changes ? '' : t.values[f.name] ?? last, last }; }),
      };
    }),
    active: r && { id: r.id, name: r.name, n: Math.min(r.i + 1, r.steps.length), of: r.steps.length, text: r.steps[r.i]?.title ?? '', wait: r.wait },
  };
}
const edit = (id: string, fn: (t: Task) => void) => serial(async () => { const all = await tasks(), t = all.find((x) => x.id === id); if (t) fn(t); await saveTasks(all); await badge(); });

type Command =
  | { type: 'summary' } | { type: 'run'; taskId: string; values?: Record<string, string> } | { type: 'answer'; runId: string; answer: 'go' | 'stop' }
  | { type: 'seen'; taskId: string } | { type: 'rename'; taskId: string; name: string } | { type: 'dismiss'; taskId: string } | { type: 'daily'; taskId: string; minutes: number | null }
  | { type: 'teach' } | { type: 'taught' } | { type: 'pause'; paused: boolean } | { type: 'ignore'; site: string; ignore: boolean } | { type: 'forget' }
  | { type: 'export'; taskId: string } | { type: 'report'; taskId: string } | { type: 'reportUrl'; url: string };
async function command(c: Command): Promise<unknown> {
  switch (c.type) {
    case 'summary': return summary();
    case 'run': return start(c.taskId, c.values);
    case 'answer': return answer(c.runId, c.answer);
    case 'seen': return edit(c.taskId, (t) => { t.isNew = false; });
    case 'rename': return edit(c.taskId, (t) => { t.name = c.name.trim().slice(0, 80) || t.name; });
    case 'dismiss': await chrome.alarms.clear(`daily:${c.taskId}`); return edit(c.taskId, (t) => { t.dismissed = true; t.isNew = false; t.runs = []; t.values = {}; delete t.daily; });
    case 'daily': return serial(() => setDaily(c.taskId, c.minutes));
    case 'teach': return teach();
    case 'taught': return taught();
    case 'pause': await store.set({ paused: c.paused }); return badge();
    case 'ignore': return serial(async () => { const l = (await one<string[]>(store, 'ignored', [])).filter((x) => x !== c.site); await store.set({ ignored: c.ignore ? [...l, c.site] : l }); });
    case 'forget': return serial(async () => {
      for (const t of await tasks()) await chrome.alarms.clear(`daily:${t.id}`);
      log = []; values = {};
      await Promise.all([store.remove(['log', 'tasks', 'key']), memory.clear()]);
      key = undefined; tabNames = undefined; await badge();
    });
    case 'export': return bundle(c.taskId);
    case 'report': return openReport(c.taskId);
    case 'reportUrl': { const u = new URL(c.url); if (!isWeb(u.href)) throw new Error('Use an address that starts with http or https.'); return store.set({ reportUrl: u.href }); }
  }
}

/** What to show when a page loads in the middle of something. */
async function overlayFor(tabId: number): Promise<Overlay | null> {
  if (await one(memory, 'teaching', 0)) return { kind: 'teach' };
  const r = await running();
  if (!r?.wait || !Object.values(r.tabs).includes(tabId)) return null;
  return { kind: 'wait', runId: r.id, wait: r.wait, n: r.i + 1, of: r.steps.length };
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (sender.url?.startsWith(chrome.runtime.getURL(''))) {
    command(m).then((data) => reply({ ok: true, data }), (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    return true;
  }
  // Pages may report what happened and pass on clicks on the card, and nothing else.
  const tab = sender.tab;
  if (!tab?.id) return;
  if (m?.type === 'event') void serial(() => onEvent(m, tab));
  if (m?.type === 'overlay?') { overlayFor(tab.id).then(reply, () => reply(null)); return true; }
  if (m?.type === 'answer') void mine(tab.id).then((ok) => { if (ok) return answer(m.runId, m.answer); });
  if (m?.type === 'taught') void taught().then((id) => { if (id) return openPopup(tab.windowId); });
  if (m?.type === 'found') void (m.yes ? openPopup(tab.windowId) : command({ type: 'dismiss', taskId: m.taskId }));
});
chrome.runtime.onInstalled.addListener(async (d) => {
  await badge();
  await injectEverywhere();
  if (d.reason === 'install') await chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
});
chrome.runtime.onStartup.addListener(async () => { await badge(); for (const t of await tasks()) if (t.daily !== undefined && !(await chrome.alarms.get(`daily:${t.id}`))) await alarm(t); });
