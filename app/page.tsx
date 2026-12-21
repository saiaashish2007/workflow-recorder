'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseBundle, type Bundle } from '../core/types';
import { Report } from './report';

const KEY = 'workflow-recorder:last';

export default function Page() {
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [sample, setSample] = useState(false);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [over, setOver] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const load = useCallback((data: unknown, isSample = false) => {
    try {
      const b = parseBundle(data);
      setBundle(b); setSample(isSample); setError('');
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
    try { load(JSON.parse(await f.text())); } catch { setError('That file could not be read. Choose the .recording.json file saved by the extension.'); }
  };
  const openSample = async () => {
    try { const r = await fetch('/sample.recording.json'); if (!r.ok) throw new Error(); load(await r.json(), true); }
    catch { setError('The sample could not be loaded. Check your connection and try again.'); }
  };
  const close = () => { localStorage.removeItem(KEY); setBundle(null); setSample(false); };
  const id = useMemo(() => (bundle ? `${bundle.name}-${bundle.exportedAt}` : ''), [bundle]);

  if (!ready) return null;
  if (bundle) return <Report key={id} bundle={bundle} sample={sample} onClose={close} />;

  return (
    <main className="start">
      <p className="brand">Workflow Recorder</p>
      <h1>See how a repetitive task is really done</h1>
      <p className="lede">Record someone doing the task a few times. You get the steps, the time each one takes, the monthly cost, and a first draft of a bot that asks before it saves anything.</p>
      <div className={`drop${over ? ' over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files[0]); }}>
        <p>Drop a recording here, or choose one from your computer.</p>
        <div className="actions">
          <button className="primary" onClick={() => file.current?.click()}>Choose recording</button>
          <button onClick={openSample}>Open the sample</button>
        </div>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} />
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <h2>Make a recording</h2>
      <p><a href="/workflow-recorder-extension.zip" download>Download the Chrome extension</a> and unzip it.</p>
      <ol className="how">
        <li>In Chrome, open <code>chrome://extensions</code>, turn on Developer mode, choose Load unpacked and pick the unzipped folder.</li>
        <li>Click the extension, name the task and start recording. Do the task as you normally would.</li>
        <li>Press Next item each time you begin another one. Three to five items is enough to see a pattern.</li>
        <li>Press Finish, then Open report.</li>
      </ol>
      <p className="note">Recordings stay in this browser. Typed and copied values are replaced with codes before they are saved, so this page never receives them.</p>
    </main>
  );
}
