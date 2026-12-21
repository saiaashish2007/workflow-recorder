import type { Summary, TaskView } from './protocol';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const view = $('view'), error = $('error'), on = $<HTMLInputElement>('on');
if (location.search.includes('tab')) document.body.classList.add('tab');
let openId = '', askId = '', first = true, drawn = '';

async function send<T = unknown>(msg: object): Promise<T> {
  const r = await chrome.runtime.sendMessage(msg);
  if (!r?.ok) throw new Error(r?.error ?? 'The extension did not respond. Close this and open it again.');
  return r.data as T;
}
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: object = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
}
function button(text: string, act: () => unknown, className = '') {
  const b = h('button', { type: 'button', textContent: text, className });
  b.onclick = async () => {
    error.textContent = ''; b.disabled = true;
    try { await act(); await render(true); } catch (e) { error.textContent = (e as Error).message; b.disabled = false; }
  };
  return b;
}
const clock = (m: number) => new Date(2000, 0, 1, 0, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const length = (ms: number) => (ms < 1000 ? '' : ms < 60_000 ? `about ${Math.round(ms / 1000)} sec` : `about ${Math.round(ms / 60_000)} min`);

const LOOP = `<svg viewBox="0 0 344 112" fill="none" stroke-linecap="round" aria-hidden="true"><g stroke="#d6d6d6"><path d="M4 26C60 26 62 8 118 8s58 40 114 40"/><path d="M4 56c56 0 58-14 114-14s58 14 114 14"/><path d="M4 86c56 0 58 18 114 18s58-40 114-40"/></g><path d="M232 56h84" stroke="#0a0a0a" stroke-width="1.6"/><path d="m309 49 8 7-8 7" stroke="#0a0a0a" stroke-width="1.6" stroke-linejoin="round"/><g fill="#fff" stroke="#9a9a9a"><circle cx="118" cy="8" r="4"/><circle cx="118" cy="42" r="4"/><circle cx="118" cy="104" r="4"/></g><circle cx="232" cy="56" r="7" fill="#ff5a1f"/></svg>`;

function run(t: TaskView) {
  if (t.fields.some((f) => f.changes || !f.value)) { askId = askId === t.id ? '' : t.id; openId = ''; return; }
  return go(t, {});
}
async function go(t: TaskView, values: Record<string, string>) {
  await send({ type: 'run', taskId: t.id, values });
  askId = '';
  if (!document.body.classList.contains('tab')) window.close();
}

function card(t: TaskView, busy: boolean) {
  const el = h('section', { className: 'task' });
  const toggle = h('button', { type: 'button', textContent: t.name });
  toggle.setAttribute('aria-expanded', String(openId === t.id));
  toggle.onclick = () => { openId = openId === t.id ? '' : t.id; askId = ''; void render(true); };
  const doIt = button('Do it', () => run(t), 'main');
  doIt.setAttribute('aria-label', `Do it: ${t.name}`);
  doIt.disabled = busy;
  const facts = [`${t.steps.length} ${t.steps.length === 1 ? 'step' : 'steps'}`, length(t.ms), t.daily !== null ? `every day at ${clock(t.daily)}` : t.usual !== null ? `usually ${clock(t.usual)}` : ''].filter(Boolean).join(' · ');
  el.append(h('div', { className: 'top' }, h('div', {}, h('h2', {}, toggle), h('p', { className: 'meta' }, ...(t.isNew ? [h('span', { className: 'new' }, 'New · ')] : []), facts)), doIt));

  if (askId === t.id) {
    const asked = t.fields.filter((f) => f.changes || !f.value);
    const form = h('form', {}, h('p', {}, 'Leave anything blank and I’ll stop there for you to do it.'));
    const inputs = asked.map((f) => {
      const id = `f-${f.name}`;
      const input = h('input', { type: 'text', id, value: f.value, placeholder: f.last ? `Last time: ${f.last}` : '', autocomplete: 'off' });
      form.append(h('div', { className: 'f' }, h('label', { htmlFor: id }, f.changes ? f.label : `${f.label} (I’ll remember this)`), input));
      return [f.name, input] as const;
    });
    const start = h('button', { type: 'submit', className: 'main', textContent: 'Start' });
    form.append(h('div', { className: 'row' }, start, button('Cancel', () => { askId = ''; })));
    form.onsubmit = async (e) => {
      e.preventDefault(); start.disabled = true; error.textContent = '';
      try { await go(t, Object.fromEntries(inputs.map(([n, i]) => [n, i.value]))); await render(true); } catch (x) { error.textContent = (x as Error).message; start.disabled = false; }
    };
    el.append(form);
    setTimeout(() => inputs[0]?.[1].focus());
  }
  if (openId === t.id) {
    const time = h('input', { type: 'time', value: hhmm(t.daily ?? t.usual ?? 600), ariaLabel: 'Time' });
    const daily = h('input', { type: 'checkbox', className: 'switch', id: `d-${t.id}`, checked: t.daily !== null });
    const set = async () => { const [a, b] = time.value.split(':').map(Number); if (Number.isFinite(a) && Number.isFinite(b)) await send({ type: 'daily', taskId: t.id, minutes: daily.checked ? a * 60 + b : null }); };
    time.onchange = set; daily.onchange = set;
    el.append(h('div', { className: 'more' },
      h('ol', {}, ...t.steps.map((s, i) => h('li', {}, h('b', {}, String(i + 1)), h('span', {}, s.title), ...(s.ask ? [h('em', {}, 'asks you')] : [])))),
      h('div', { className: 'daily' }, h('label', { htmlFor: `d-${t.id}` }, 'Every day at'), time, daily),
      h('div', { className: 'links' },
        button('Rename', () => { const n = prompt('Name this task', t.name); if (n) return send({ type: 'rename', taskId: t.id, name: n }); }, 'link'),
        button('Time and cost', () => send({ type: 'report', taskId: t.id }), 'link'),
        button('Remove', () => { if (confirm(`Remove “${t.name}”? I won’t suggest it again.`)) return send({ type: 'dismiss', taskId: t.id }); }, 'link'))));
  }
  return el;
}

async function render(force = false) {
  const s = await send<Summary>({ type: 'summary' });
  if (first) { first = false; openId = s.tasks.find((t) => t.isNew)?.id ?? ''; for (const t of s.tasks) if (t.isNew) await send({ type: 'seen', taskId: t.id }); }
  // Redraw only when something changed, so typing is never interrupted.
  const now = JSON.stringify([s, openId, askId]);
  if (!force && (now === drawn || askId)) return;
  drawn = now;
  on.checked = !s.paused; $('state').textContent = s.paused ? 'Off' : 'On';
  view.replaceChildren();

  if (s.active) {
    const a = s.active, w = a.wait;
    const bar = h('i'); bar.style.width = `${(a.n / a.of) * 100}%`;
    view.append(h('section', { className: 'live' }, h('div', { className: 'bar' }, bar),
      h('h1', {}, !w ? a.name : w.kind === 'ask' ? 'OK to do this?' : 'Your turn'), h('p', {}, w ? w.text : a.text),
      ...(w?.details?.length ? [h('dl', {}, ...w.details.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))))] : []),
      h('div', { className: 'row' }, ...(w ? [button(w.kind === 'ask' ? 'Yes, do it' : 'I did it, continue', () => send({ type: 'answer', runId: a.id, answer: 'go' }), 'main')] : []), button('Stop', () => send({ type: 'answer', runId: a.id, answer: 'stop' })))));
  }
  if (s.teaching) {
    view.append(h('section', { className: 'live' }, h('h1', {}, 'Watching. Do the task once.'), h('p', {}, 'Go through it as you normally would, then come back here.'), h('div', { className: 'row' }, button('Done', async () => { const id = await send<string | null>({ type: 'taught' }); if (id) openId = id; else throw new Error('I didn’t see any steps. Try again.'); }, 'main'))));
  }
  if (!s.tasks.length && !s.active && !s.teaching) {
    const art = h('div'); art.innerHTML = LOOP;
    view.append(h('section', { className: 'pad empty' }, art.firstElementChild!, h('h1', {}, s.paused ? 'I’m switched off.' : 'Just work as usual.'),
      h('p', {}, s.paused ? 'Turn me on and I’ll notice what you do over and over.' : 'When you do the same thing three times, on any website, I’ll offer to take it over.'),
      h('p', {}, s.noticed ? `${s.noticed} ${s.noticed === 1 ? 'step' : 'steps'} seen today.` : '')));
  }
  for (const t of s.tasks) view.append(card(t, !!s.active));

  const settings = h('details', {}, h('summary', {}, 'Settings'));
  if (s.site) {
    const site = s.site;
    settings.append(h('div', { className: 'set' }, h('span', {}, `Ignore ${site}`), Object.assign(h('input', { type: 'checkbox', className: 'switch', checked: s.siteIgnored, ariaLabel: `Ignore ${site}` }), { onchange: (e: Event) => send({ type: 'ignore', site, ignore: (e.target as HTMLInputElement).checked }) })));
  }
  const url = h('input', { type: 'url', id: 'url', value: s.reportUrl });
  url.onchange = () => send({ type: 'reportUrl', url: url.value }).catch((e) => { error.textContent = e.message; });
  settings.append(h('div', { className: 'set' }, h('span', {}, 'Everything I’ve noticed'), button('Forget it all', () => { if (confirm('Delete every task and everything noticed so far?')) return send({ type: 'forget' }); })),
    h('label', { htmlFor: 'url' }, 'Report address'), url);
  const foot = h('footer');
  if (!s.teaching && !s.active) foot.append(h('div', { className: 'row' }, h('span', {}, 'Don’t want to wait?'), button('Show me once', async () => { await send({ type: 'teach' }); if (!document.body.classList.contains('tab')) window.close(); }, 'link')));
  foot.append(settings);
  view.append(foot);
}
on.onchange = async () => { await send({ type: 'pause', paused: !on.checked }); await render(true); };
const fail = (e: Error) => { error.textContent = e.message; };
render(true).catch(fail);
setInterval(() => { if (!document.querySelector('details[open]') && document.activeElement?.tagName !== 'INPUT') render().catch(fail); }, 700);
