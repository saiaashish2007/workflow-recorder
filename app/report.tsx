'use client';
import { useMemo, useState } from 'react';
import { analyze } from '../core/analyze';
import { generateBot } from '../core/codegen';
import { duration, money, toMarkdown } from '../core/report';
import { DEFAULT_HOURLY, roi, type RoiInputs } from '../core/roi';
import type { Bundle } from '../core/types';
import { Logo } from './logo';

function save(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
const host = (o: string) => o.replace(/^https?:\/\//, '');
const list = (xs: number[]) => `${xs.length > 1 ? 'items' : 'item'} ${xs.join(', ')}`;
const SOURCE = {
  column: ['Changes each time', 'A column in your spreadsheet'], constant: ['Always the same', 'Fill in once, at the top of the script'],
  read: ['Copied from a page', 'The script reads it for you'], secret: ['Private', 'A person types it'],
} as const;

function Num({ label, value, set, unit, max }: { label: string; value: number; set: (n: number) => void; unit?: string; max?: number }) {
  const [text, setText] = useState(String(value));
  return (
    <label className="num"><span>{label}</span>
      <span className="field"><input inputMode="decimal" value={text} onChange={(e) => {
        const t = e.target.value.replace(/[^\d.]/g, '');
        setText(t);
        const n = Number(t);
        if (Number.isFinite(n)) set(max === undefined ? n : Math.min(max, n));
      }} onBlur={() => setText(String(value))} />{unit && <em>{unit}</em>}</span>
    </label>
  );
}

export function Report({ bundle, sample, onClose }: { bundle: Bundle; sample: boolean; onClose: () => void }) {
  const a = useMemo(() => analyze(bundle), [bundle]);
  const [stops, setStops] = useState<number[]>([]);
  const bot = useMemo(() => generateBot(bundle, stops), [bundle, stops]);
  const [i, setI] = useState<RoiInputs>({ minutesPerItem: a.medianActiveMs / 60000, itemsPerMonth: 200, hourlyCost: DEFAULT_HOURLY, reviewMinutes: 0.25, coverage: 80, buildCost: 0, monthlyCost: 0, months: 12 });
  const set = (k: keyof RoiInputs) => (n: number) => setI((x) => ({ ...x, [k]: n }));
  const r = roi(i);
  const longest = Math.max(1, ...a.steps.map((s) => s.medianMs));
  const slow = a.steps.reduce((b, s, k) => (s.medianMs > a.steps[b].medianMs ? k : b), 0);
  const file = bundle.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workflow';
  const waiting = a.steps.reduce((n, s) => n + s.medianWaitMs, 0);
  const fastest = Math.min(...a.runs.map((x) => x.activeMs)), slowest = Math.max(...a.runs.map((x) => x.activeMs));

  return (
    <main className="report">
      <header>
        <Logo />
        <div className="actions">
          <button onClick={() => save(`${file}-report.md`, toMarkdown(a, bot, i), 'text/markdown')}>Download report</button>
          <button onClick={onClose}>Close</button>
        </div>
      </header>
      {sample && <p className="banner">This is a sample. An automated test recorded it on two made-up systems at robot speed, so the times are far shorter than a person’s.</p>}

      <h1>{a.name}</h1>
      <p className="lede">
        Each item takes <strong>{duration(a.medianActiveMs)}</strong> of hands-on work across {a.steps.length} steps{a.apps.length > 1 ? ` and ${a.apps.length} systems` : ''}.
        {a.transfers.length > 0 && <> The same information is entered again <strong>{a.transfers.length} {a.transfers.length === 1 ? 'time' : 'times'}</strong>.</>}
        {' '}Measured from {a.runCount} recorded {a.runCount === 1 ? 'item' : 'items'}{a.runCount > 1 && fastest !== slowest ? `, ranging from ${duration(fastest)} to ${duration(slowest)}` : ''}.
      </p>
      {a.runCount < 3 && <p className="banner">This is based on fewer than three times, so treat the numbers as rough.</p>}

      <section>
        <h2>How it’s done today</h2>
        <p>Times are the middle value across recordings.{waiting > 0 ? ` Pauses over a minute are left out, about ${duration(waiting)} per item.` : ''} The script stops for a person wherever a step is marked.</p>
        <div className="scroll"><table className="steps">
          <thead><tr><th>Step</th><th>Where</th><th className="time">Time</th><th>Done in</th><th>Ask first</th></tr></thead>
          <tbody>{a.steps.map((m, k) => (
            <tr key={k} className={k === slow ? 'slow' : ''}>
              <td><div className="what"><span className="n">{k + 1}</span><span>{m.step.title}{m.corrections > 0 && <small>Corrected {m.corrections} {m.corrections === 1 ? 'time' : 'times'}</small>}{m.reordered && <small>Done in a different order at times</small>}</span></div></td>
              <td className="where">{host(m.step.origin)}</td>
              <td className="time"><i style={{ width: `${Math.max(2, (m.medianMs / longest) * 100)}%` }} /><b>{m.medianMs < 1000 ? '<1 sec' : duration(m.medianMs)}</b></td>
              <td>{m.seen === a.runCount ? 'All' : `${m.seen} of ${a.runCount}`}</td>
              <td>{['open', 'copy', 'back'].includes(m.step.kind) ? null : <input type="checkbox" aria-label={`Ask before step ${k + 1}`} checked={bot.approvals.includes(k)} disabled={m.commits} title={m.commits ? 'This step saves or sends something, so it always asks.' : undefined}
                onChange={(e) => setStops((s) => (e.target.checked ? [...s, k] : s.filter((x) => x !== k)))} />}</td>
            </tr>))}</tbody>
        </table></div>
      </section>

      <div className="pair">
        <section>
          <h2>Entered more than once</h2>
          {a.transfers.length ? <ul className="moves">{a.transfers.map((t, k) => (
            <li key={k}><span><strong>{t.from}</strong>{t.fromApp && <small>{t.fromApp}</small>}</span><span className="to">{t.how === 'retyped' ? 'retyped into' : t.how === 'both' ? 'pasted or retyped into' : 'pasted into'}</span><span><strong>{t.to}</strong><small>{t.toApp}, {t.runs} of {a.runCount} items</small></span></li>
          ))}</ul> : <p>No value was copied or typed into a second place.</p>}
        </section>
        <section>
          <h2>Done differently</h2>
          {a.extras.length + a.skipped.length ? <ul className="diffs">
            {a.extras.map((v, k) => <li key={`e${k}`}><strong>{v.title}</strong><small>Extra step in {list(v.runs)}</small></li>)}
            {a.skipped.map((v, k) => <li key={`s${k}`}><strong>{v.title}</strong><small>Skipped in {list(v.runs)}</small></li>)}
          </ul> : <p>Every item followed the same steps.</p>}
          {a.extras.length + a.skipped.length > 0 && <p>Ask the person who does this why. These are often the rules nobody has written down.</p>}
        </section>
      </div>

      <section>
        <h2>What it costs</h2>
        <div className="cost">
          <div className="inputs">
            <Num label="Items per month" value={i.itemsPerMonth} set={set('itemsPerMonth')} />
            <Num label="Cost of an hour of work" value={i.hourlyCost} set={set('hourlyCost')} unit="$" />
            <Num label="Share a bot could handle" value={i.coverage} set={set('coverage')} unit="%" max={100} />
            <Num label="Minutes to approve each one" value={i.reviewMinutes} set={set('reviewMinutes')} />
            <Num label="Cost to build" value={i.buildCost} set={set('buildCost')} unit="$" />
            <Num label="Cost to run each month" value={i.monthlyCost} set={set('monthlyCost')} unit="$" />
          </div>
          <dl>
            <div><dt>Today</dt><dd>{money(r.costNow)}<small>{r.hoursNow.toFixed(1)} hours a month</small></dd></div>
            <div><dt>Could be freed up</dt><dd>{money(r.valuePerMonth)}<small>{r.hoursSaved.toFixed(1)} hours a month</small></dd></div>
            <div><dt>Return in 12 months</dt><dd>{r.roi === null ? '–' : `${(r.roi * 100).toFixed(0)}%`}<small>{r.roi === null ? 'Enter build and running costs' : r.neverPaysBack ? 'At these numbers it never pays back' : r.paybackMonths !== null ? `Pays back in ${r.paybackMonths.toFixed(1)} months` : 'No build cost entered'}</small></dd></div>
          </dl>
        </div>
        <p className="note">Only the time per item is measured. The other numbers are yours to change. The hourly figure is the US private-sector average for June 2026, wages plus benefits, which Soren’s ROI guide cites from the Bureau of Labor Statistics.</p>
      </section>

      <section>
        <h2>Run it on a whole spreadsheet</h2>
        <p>The extension does this task one at a time. For a long list, developers can use this Playwright script. It follows the same steps for every row and waits for a yes before each marked step.</p>
        {bot.warnings.length > 0 && <ul className="warn">{bot.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        {bot.params.length > 0 && <div className="scroll"><table>
          <thead><tr><th>Value</th><th>In the recordings</th><th>Where the script gets it</th></tr></thead>
          <tbody>{bot.params.map((p, k) => <tr key={k}><td><code>{p.name}</code></td><td>{SOURCE[p.source][0]}</td><td>{SOURCE[p.source][1]}</td></tr>)}</tbody>
        </table></div>}
        <div className="actions">
          <button className="primary" onClick={() => save('bot.mjs', bot.script, 'text/javascript')}>Download script</button>
          <button onClick={() => save('items.csv', bot.csv, 'text/csv')}>Download spreadsheet template</button>
        </div>
        <details><summary>Read the script</summary><pre tabIndex={0}>{bot.script}</pre></details>
      </section>
    </main>
  );
}
