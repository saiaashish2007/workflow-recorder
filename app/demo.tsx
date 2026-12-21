'use client';
import { useEffect, useRef, useState } from 'react';

const ROWS = [['Bluebird Bakery', '$1,284.50'], ['Harlan & Sons', '$310.00'], ['Quill Stationery', '$92.75'], ['Tamarind Catering', '$4,410.20'], ['Osprey Marine', '$77.00'], ['Juniper Dental', '$655.10']];
/** Frames: three rows entered by hand, the card appears, then the rest go in quickly. */
const AT = [900, 1900, 2900, 3700, 5900, 6500, 7000, 7500];

/** An illustration that plays once it is on screen. */
export function Demo() {
  const [frame, setFrame] = useState(0);
  const [round, setRound] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { const t = setTimeout(() => setFrame(4)); return () => clearTimeout(t); }
    let timers: ReturnType<typeof setTimeout>[] = [];
    const seen = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      seen.disconnect();
      timers = AT.map((ms, i) => setTimeout(() => setFrame(i + 1), ms));
    }, { threshold: 0.4 });
    if (box.current) seen.observe(box.current);
    return () => { seen.disconnect(); timers.forEach(clearTimeout); };
  }, [round]);
  const rows = frame < 4 ? frame : frame < 6 ? 3 : Math.min(6, frame - 2);
  return (
    <div className="demo" ref={box}>
      <div className="chrome"><i /><i /><i /><span>billing.example.com/invoices</span>{frame === AT.length && <button onClick={() => { setFrame(0); setRound((n) => n + 1); }}>Play again</button>}</div>
      <div className="sheet" aria-hidden="true">
        <div className="tr th"><span>Customer</span><span>Amount</span><span>Entered by</span></div>
        {ROWS.map(([a, b], i) => <div key={a} className={`tr${i < rows ? ' in' : ''}`}><span>{a}</span><span>{b}</span><span className={i > 2 ? 'auto' : ''}>{i > 2 ? 'Workflow Recorder' : 'You'}</span></div>)}
        <div className={`pop${frame === 4 ? ' in' : ''}`}><div className="marks"><i /><i /><i /></div><strong>You’ve done this 3 times.</strong><p>Save invoice on billing.example.com. I can do it for you from now on.</p><div><b>Show me</b><b>Not a task</b></div></div>
      </div>
      <p className="sr">Illustration: after three invoices are entered by hand, the extension offers to take over and enters the rest.</p>
    </div>
  );
}
