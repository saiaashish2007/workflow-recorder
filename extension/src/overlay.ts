import type { Overlay } from './protocol';

const CSS_TEXT = `
:host{all:initial}
.card{position:fixed;right:20px;bottom:20px;z-index:2147483647;width:340px;box-sizing:border-box;padding:18px;background:#fff;color:#0a0a0a;border:1px solid #e4e4e4;border-radius:18px;box-shadow:0 24px 60px -12px rgba(0,0,0,.28);font:400 14px/1.45 Geist,system-ui,sans-serif;animation:in .28s cubic-bezier(.2,.8,.2,1)}
.card.slim{width:auto;max-width:360px;padding:10px 10px 10px 16px;border-radius:99px;display:flex;align-items:center;gap:12px;animation:none}
@keyframes in{from{opacity:0;transform:translateY(14px)}}
h2{margin:0;font-size:18px;font-weight:400;letter-spacing:-.02em;line-height:1.25}
p{margin:6px 0 0;color:#5c5c5c}
.marks{display:flex;gap:5px;margin:0 0 12px}.marks i{width:22px;height:4px;border-radius:9px;background:#0a0a0a}.marks i:last-child{background:#ff5a1f}
.row{display:flex;gap:8px;margin-top:16px;flex-wrap:wrap}
button{font:500 13px/1 Geist,system-ui,sans-serif;padding:10px 15px;border-radius:99px;border:1px solid #dcdcdc;background:#fff;color:#0a0a0a;cursor:pointer}
button:hover{background:#f4f4f4}button.main{background:#0a0a0a;border-color:#0a0a0a;color:#fff}button.main:hover{background:#2b2b2b}
button:focus-visible{outline:2px solid #ff5a1f;outline-offset:2px}
dl{margin:12px 0 0;max-height:160px;overflow:auto;border-top:1px solid #ececec}dl div{display:flex;justify-content:space-between;gap:14px;padding:7px 0;border-bottom:1px solid #ececec}dt{color:#5c5c5c}dd{margin:0;text-align:right;overflow-wrap:anywhere}
.slim span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@media (prefers-reduced-motion:reduce){.card{animation:none}}`;

/** The small card in the corner of the page. Lives in a closed shadow root, so the page cannot read it. */
export function setupOverlay() {
  let hostEl: HTMLElement | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: object = {}, ...kids: (Node | string)[]) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e as HTMLElementTagNameMap[K]; };
  const hide = () => { clearTimeout(timer); hostEl?.remove(); hostEl = undefined; };
  // Only a real click counts. The page cannot press these for the person.
  const button = (text: string, msg: object, className = '') => {
    const b = el('button', { type: 'button', textContent: text, className });
    b.addEventListener('click', (e) => { if (!e.isTrusted) return; e.stopPropagation(); hide(); chrome.runtime.sendMessage(msg).catch(() => {}); });
    return b;
  };

  function show(o: Overlay | null) {
    hide();
    if (!o || !document.documentElement) return;
    const card = el('div', { className: 'card' });
    card.setAttribute('role', 'status');
    if (o.kind === 'found') {
      card.append(el('div', { className: 'marks' }, el('i'), el('i'), el('i')), el('h2', {}, `You’ve done this ${o.count} times.`), el('p', {}, `${o.name}. I can do it for you from now on.`),
        el('div', { className: 'row' }, button('Show me', { type: 'found', taskId: o.taskId, yes: true }, 'main'), button('Not a task', { type: 'found', taskId: o.taskId, yes: false })));
    } else if (o.kind === 'step') {
      card.classList.add('slim');
      card.append(el('span', {}, `${o.n}/${o.of}  ${o.text}`), button('Stop', { type: 'answer', runId: o.runId, answer: 'stop' }));
    } else if (o.kind === 'teach') {
      card.classList.add('slim');
      card.append(el('span', {}, 'Watching. Do the task once.'), button('Done', { type: 'taught' }, 'main'));
    } else if (o.kind === 'wait') {
      const ask = o.wait.kind === 'ask';
      card.append(el('h2', {}, ask ? 'OK to do this?' : 'Your turn'), el('p', {}, o.wait.text));
      if (o.wait.details?.length) card.append(el('dl', {}, ...o.wait.details.map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, v)))));
      card.append(el('div', { className: 'row' }, button(ask ? 'Yes, do it' : 'I did it, continue', { type: 'answer', runId: o.runId, answer: 'go' }, 'main'), button('Stop', { type: 'answer', runId: o.runId, answer: 'stop' })));
    } else {
      card.append(el('h2', {}, 'Done'), el('p', {}, o.text));
      timer = setTimeout(hide, 5000);
    }
    hostEl = el('div');
    const root = hostEl.attachShadow({ mode: 'closed' });
    root.append(el('style', { textContent: CSS_TEXT }), card);
    // Keep the page and the recorder from seeing clicks on the card.
    for (const t of ['pointerdown', 'mousedown', 'keydown']) hostEl.addEventListener(t, (e) => e.stopPropagation());
    document.documentElement.append(hostEl);
  }

  chrome.runtime.onMessage.addListener((m) => { if (m?.type === 'overlay') show(m.overlay); });
  const ask = () => chrome.runtime.sendMessage({ type: 'overlay?' }).then((o) => { if (o) show(o); }).catch(() => {});
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ask, { once: true }); else void ask();
}
