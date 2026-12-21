'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseBundle, type Bundle } from '../core/types';
import { Demo } from './demo';
import { Logo } from './logo';
import { Report } from './report';

const KEY = 'workflow-recorder:last';
const ZIP = '/workflow-recorder-extension.zip';
const REPO = 'https://github.com/saiaashish2007/workflow-recorder';
/** Set this once the extension is listed. The button then installs in one click. */
const STORE = '';

const S = { fill: 'none', stroke: '#8a8a8a', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
const TASKS = [
  { name: 'Copying between systems', text: 'Orders into billing, leads into a CRM, forms into a spreadsheet tool.', art: <><rect x="14" y="30" width="62" height="84" rx="7" /><rect x="124" y="30" width="62" height="84" rx="7" /><path d="M26 50h38M26 66h26M26 82h34M136 50h38M136 82h34" stroke="#cfcfcf" /><path d="M52 66h84" stroke="#0a0a0a" /><path d="m130 61 6 5-6 5" stroke="#0a0a0a" /><circle cx="52" cy="66" r="4" fill="#ff5a1f" stroke="none" /></> },
  { name: 'Working through a queue', text: 'Open the next ticket, set a status, write a line, save.', art: <><rect x="40" y="20" width="120" height="26" rx="7" stroke="#cfcfcf" /><rect x="40" y="58" width="120" height="26" rx="7" stroke="#0a0a0a" /><rect x="40" y="96" width="120" height="26" rx="7" stroke="#cfcfcf" /><path d="M72 33h52M72 109h40" stroke="#cfcfcf" /><path d="M72 71h64" /><path d="m52 71 4 4 7-8" stroke="#ff5a1f" strokeWidth="1.8" /></> },
  { name: 'Pulling the same report', text: 'Same page, same filters, same download, every Monday.', art: <><path d="M32 118h136" stroke="#0a0a0a" /><path d="M46 118V88h18v30M78 118V70h18v48M110 118V80h18v38" /><path d="M142 118V44h18v74" stroke="#0a0a0a" /><path d="m46 66 32-22 32 14 41-32" stroke="#ff5a1f" strokeWidth="1.6" /></> },
  { name: 'Daily check-ins', text: 'The site you open at ten each morning, and whatever you do there.', art: <><circle cx="100" cy="70" r="48" /><path d="M100 28v6M100 106v6M58 70h6M136 70h6" /><path d="M100 70 78 50" stroke="#0a0a0a" strokeWidth="1.6" /><path d="M100 70V38" stroke="#0a0a0a" strokeWidth="1.6" /><circle cx="100" cy="70" r="4" fill="#ff5a1f" stroke="none" /></> },
];

export default function Page() {
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [sample, setSample] = useState(false);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const load = useCallback((data: unknown, isSample = false) => {
    try {
      const b = parseBundle(data);
      setBundle(b); setSample(isSample); setError(''); scrollTo(0, 0);
      if (!isSample) try { localStorage.setItem(KEY, JSON.stringify(b)); } catch { /* Too large to remember; still shown. */ }
    } catch (e) { setError((e as Error).message); }
  }, []);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window || e.origin !== location.origin || e.data?.type !== 'workflow-recorder:data') return;
      window.postMessage({ type: 'workflow-recorder:received' }, location.origin);
      load(e.data.data);
    };
    window.addEventListener('message', onMessage);
    const last = localStorage.getItem(KEY);
    if (last) try { load(JSON.parse(last)); } catch { localStorage.removeItem(KEY); }
    setReady(true);
    return () => window.removeEventListener('message', onMessage);
  }, [load]);

  const read = async (f?: File) => {
    if (!f) return;
    try { load(JSON.parse(await f.text())); } catch { setError('That file could not be read. Choose a .recording.json file.'); }
  };
  const openSample = async () => {
    try { const r = await fetch('/sample.recording.json'); if (!r.ok) throw new Error(); load(await r.json(), true); }
    catch { setError('The sample could not be loaded. Check your connection and try again.'); }
  };
  const close = () => { localStorage.removeItem(KEY); setBundle(null); setSample(false); };
  const id = useMemo(() => (bundle ? `${bundle.name}-${bundle.exportedAt}` : ''), [bundle]);

  if (ready && bundle) return <Report key={id} bundle={bundle} sample={sample} onClose={close} />;
  const add = STORE ? { href: STORE } : { href: ZIP, download: true, onClick: () => document.getElementById('add')?.scrollIntoView({ behavior: 'smooth' }) };

  return (
    <>
      <nav><div><Logo /><span className="links"><a href="#add">Install</a><a href="/privacy">Privacy</a><a href={REPO}>GitHub</a></span><a className="pill" {...add}>Add to Chrome</a></div></nav>
      <main className="home">
        <header className="hero">
          <h1>Do it three times. Then never again.</h1>
          <p>A Chrome extension that notices what you do over and over, and does it for you.</p>
          <a className="pill big" {...add}>Add to Chrome</a>
        </header>

        <section className="cells" aria-label="What it can take over">
          {TASKS.map((t) => <div key={t.name}><svg viewBox="0 0 200 140" {...S} aria-hidden="true">{t.art}</svg><h2>{t.name}</h2><p>{t.text}</p></div>)}
        </section>

        <section>
          <h2 className="big">You work. It catches on.</h2>
          <p className="sub">Nothing to record, name or set up. On the third time, a card appears in the corner.</p>
          <Demo />
        </section>

        <section className="rules">
          <h2 className="big">It knows when to stop.</h2>
          <dl>
            <div><dt>Something is different each time</dt><dd>It asks you for just that, and fills in the rest.</dd></div>
            <div><dt>It’s about to save, send or pay</dt><dd>It shows you what it entered and waits for your yes.</dd></div>
            <div><dt>The page has changed</dt><dd>It hands that step to you, then carries on.</dd></div>
            <div><dt>You typed something private</dt><dd>Your typing is scrambled before it’s saved, and it all stays on your computer. Passwords are never read.</dd></div>
          </dl>
        </section>

        <section id="add" className="add">
          <div><h2 className="big">Add it to Chrome</h2>{!STORE && <p className="sub">It isn’t in the Chrome Web Store yet, so Chrome needs two extra clicks.</p>}<a className="pill big" {...(STORE ? { href: STORE } : { href: ZIP, download: true })}>{STORE ? 'Add to Chrome' : 'Download'}</a></div>
          {!STORE && <ol>
            <li>Double-click the download. A <b>folder</b> with the same name appears next to it.</li>
            <li>Go to <code>chrome://extensions</code> and turn on <b>Developer mode</b>.</li>
            <li>Click <b>Load unpacked</b> and choose that folder, not the zip. That’s it.</li>
          </ol>}
        </section>
      </main>
      <footer><div><Logo />
        <span><button onClick={openSample}>See a sample report</button><button onClick={() => file.current?.click()}>Open a report file</button><a href="/privacy">Privacy</a><a href={REPO}>GitHub</a></span>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} />
        {error && <p className="error" role="alert">{error}</p>}
      </div></footer>
    </>
  );
}
