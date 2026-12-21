interface Summary {
  reportUrl: string;
  active: { name: string; startedAt: number; events: number; done: number } | null;
  workflows: { id: string; name: string; runs: number }[];
}
const view = document.getElementById('view')!;
const error = document.getElementById('error')!;
let timer: ReturnType<typeof setInterval> | undefined;
let notice = '';

async function ask<T = unknown>(msg: object): Promise<T> {
  const r = await chrome.runtime.sendMessage(msg);
  if (!r?.ok) throw new Error(r?.error ?? 'The recorder did not respond. Reload the extension and try again.');
  return r.data as T;
}
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: object = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
}
function button(text: string, act: () => Promise<unknown>, className = '') {
  const b = h('button', { type: 'button', textContent: text, className });
  b.onclick = async () => {
    error.textContent = ''; b.disabled = true;
    try { await act(); await render(); } catch (e) { error.textContent = (e as Error).message; b.disabled = false; }
  };
  return b;
}
const items = (n: number) => `${n} ${n === 1 ? 'item' : 'items'} recorded`;

async function download(id: string, name: string) {
  const data = await ask(({ type: 'export', workflowId: id }));
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  h('a', { href: url, download: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workflow'}.recording.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function render() {
  clearInterval(timer);
  const s = await ask<Summary>({ type: 'summary' });
  view.replaceChildren();
  if (notice) { error.textContent = notice; notice = ''; }
  if (s.active) {
    const a = s.active;
    const clock = h('div', { className: 'clock' });
    const tick = () => { const n = Math.max(0, Math.floor((Date.now() - a.startedAt) / 1000)); clock.textContent = `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; };
    tick(); timer = setInterval(tick, 1000);
    view.append(
      h('h1', {}, h('span', { className: 'dot' }), `Recording “${a.name}”`), clock,
      h('p', {}, `Item ${a.done + 1}. What you type is hidden before it is saved.`),
      h('div', { className: 'row' }, button('Next item', () => ask({ type: 'next' })), button('Finish', async () => { if (!(await ask<boolean>({ type: 'finish' }))) notice = 'Nothing happened during that last item, so it was not saved.'; })),
      h('p', { style: 'margin:10px 0 0' }, 'Shortcuts: Alt+Shift+N for next item, Alt+Shift+F to finish.'),
      button('Discard this item', () => ask({ type: 'discard' }), 'text danger'),
    );
    return;
  }
  const name = h('input', { id: 'name', placeholder: 'Enter weekly invoices', autocomplete: 'off', maxLength: 80 });
  const go = button('Start recording', async () => {
    if (!name.value.trim()) { name.focus(); throw new Error('Give the task a name first.'); }
    await ask({ type: 'start', name: name.value });
  }, 'main');
  name.onkeydown = (e) => { if (e.key === 'Enter') go.click(); };
  view.append(h('h1', {}, 'Record a repetitive task'), h('label', { htmlFor: 'name' }, 'What is the task?'), name, go);
  if (s.workflows.length) {
    const list = h('ul');
    for (const w of s.workflows) {
      const report = button('Open report', () => ask({ type: 'report', workflowId: w.id }));
      report.disabled = !w.runs;
      const links = h('div', { className: 'links' });
      if (w.runs) links.append(button('Save file', () => download(w.id, w.name), 'text'), button('Delete last item', () => ask({ type: 'deleteLast', workflowId: w.id }), 'text'));
      links.append(button('Delete task', async () => { if (confirm(`Delete “${w.name}” and everything recorded for it?`)) await ask({ type: 'delete', workflowId: w.id }); }, 'text danger'));
      list.append(h('li', {}, h('strong', {}, w.name), h('span', {}, items(w.runs)),
        h('div', { className: 'row' }, button('Record more', () => ask({ type: 'start', workflowId: w.id })), report), links));
    }
    view.append(h('h2', {}, 'Your tasks'), list);
  }
  const url = h('input', { id: 'url', value: s.reportUrl, type: 'url' });
  view.append(h('details', {}, h('summary', {}, 'Report address'), h('form', { onsubmit: (e: Event) => e.preventDefault() }, h('label', { htmlFor: 'url' }, 'Where the report app is running'), url, button('Save address', () => ask({ type: 'reportUrl', url: url.value }), 'main'))));
}
render().catch((e) => { error.textContent = e.message; });
