import type { Bundle, Locator, Target } from './types';
import { analyze, type Analysis, type MergedStep } from './analyze';

export interface Param {
  name: string;
  label: string;
  /** column: changes per item. constant: same every time. read: copied off a page. secret: a person types it. */
  source: 'column' | 'constant' | 'read' | 'secret';
  usedBy: number[];
}
export interface Bot { script: string; csv: string; params: Param[]; approvals: number[]; warnings: string[] }

type Slot = { step: number; part: 'value' | 'text' | 'row' | 'checked'; vec: (string | null)[]; len: number; label: string };

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'value';
const js = (x: unknown) => JSON.stringify(x);
const cssOf = (t?: Target) => t?.locators.find((l) => l.by === 'css')?.value;

function slotsOf(m: MergedStep, i: number): Slot[] {
  const s = m.step, out: Slot[] = [];
  const add = (part: Slot['part'], label: string, get: (x: NonNullable<MergedStep['perRun'][number]>) => { fp: string; len: number } | undefined) => {
    const vals = m.perRun.map((x) => (x ? get(x) : undefined));
    out.push({ step: i, part, label, vec: vals.map((v) => v?.fp ?? null), len: Math.max(0, ...vals.map((v) => v?.len ?? 0)) });
  };
  const label = s.target?.label ?? s.kind;
  if (s.target?.row) add('row', s.target.row.column, (x) => x.target?.row?.value);
  if (s.target?.text) add('text', label, (x) => x.target?.text);
  if (s.kind === 'open' && !s.start && s.value) add('value', 'page address', (x) => x.value);
  if (['fill', 'select', 'radio', 'upload', 'copy'].includes(s.kind) && !s.secret && s.value) add('value', label, (x) => x.value);
  if (s.kind === 'check' && new Set(m.perRun.filter(Boolean).map((x) => x!.checked)).size > 1)
    add('checked', label, (x) => ({ fp: String(x.checked), len: 9 }));
  return out;
}

export function bind(a: Analysis, included: number[]) {
  const slots = included.flatMap((i) => slotsOf(a.steps[i], i));
  const groups: { slots: Slot[]; vec: (string | null)[] }[] = [];
  for (const s of slots) {
    // Short values often match by chance, so they never share a column.
    const g = s.part === 'checked' || s.len < 3 ? undefined : groups.find((x) => {
      if (x.slots[0].part === 'checked' || x.slots[0].len < 3) return false;
      let overlap = 0;
      for (let r = 0; r < s.vec.length; r++) {
        if (s.vec[r] === null || x.vec[r] === null) continue;
        if (s.vec[r] !== x.vec[r]) return false;
        overlap++;
      }
      return overlap > 0;
    });
    if (g) { g.slots.push(s); g.vec = g.vec.map((v, r) => v ?? s.vec[r]); } else groups.push({ slots: [s], vec: [...s.vec] });
  }

  const names = new Set<string>();
  const binding = new Map<string, Param>();
  const params: Param[] = [];
  for (const g of groups) {
    const first = g.slots[0], head = a.steps[first.step];
    const isCopy = head.step.kind === 'copy' && first.part === 'value';
    if (isCopy && g.slots.length === 1) continue; // Copied but never used in the browser.
    const seen = g.vec.filter((v) => v !== null);
    const places = new Set(head.perRun.filter(Boolean).map((x) => cssOf(x!.target)));
    const readable = isCopy && a.runCount > 1 && places.size === 1 && !!cssOf(head.step.target) && head.perRun.every((x) => !x || x.wholeElement);
    const constant = a.runCount > 1 && seen.length > 1 && new Set(seen).size === 1;
    const labelled = g.slots.find((s) => a.steps[s.step].step.kind === 'fill') ?? first;
    let name = slug(labelled.label);
    for (let n = 2; names.has(name); n++) name = `${slug(labelled.label)}_${n}`;
    names.add(name);
    const p: Param = { name, label: labelled.label, source: readable ? 'read' : constant ? 'constant' : 'column', usedBy: g.slots.map((s) => s.step) };
    params.push(p);
    for (const s of g.slots) binding.set(`${s.step}:${s.part}`, p);
  }
  for (const i of included) if (a.steps[i].step.secret) params.push({ name: slug(a.steps[i].step.target?.label ?? 'secret'), label: a.steps[i].step.target?.label ?? 'Secret', source: 'secret', usedBy: [i] });
  return { params, binding };
}

/** A path through the page layout, which can silently point at the wrong thing after a redesign. */
export const positional = (l: Locator) => l.by === 'css' && (l.value.includes(' > ') || l.value.includes(':nth-of-type'));
const onlyPositional = (t?: Target) => !!t && !t.text && t.locators.every(positional);

function candidates(ls: Locator[]): string {
  const named = ls.filter((l) => !positional(l));
  const one = (named.length ? named : ls).map((l) => {
    switch (l.by) {
      case 'testid': return `(s) => s.getByTestId(${js(l.value)})`;
      case 'role': return `(s) => s.getByRole(${js(l.role)}, { name: ${js(l.name)}, exact: true })`;
      case 'label': return `(s) => s.getByLabel(${js(l.value)}, { exact: true })`;
      case 'placeholder': return `(s) => s.getByPlaceholder(${js(l.value)}, { exact: true })`;
      case 'css': return `(s) => s.locator(${js(l.value)})`;
    }
  });
  return `[${one.join(', ')}]`;
}

/**
 * Writes a Playwright script from the recording. Steps that look like they save or
 * send something always wait for a person. `extraApprovals` adds more stops.
 */
export function generateBot(bundle: Bundle, extraApprovals: number[] = []): Bot {
  const a = analyze(bundle);
  const included = a.steps.map((_, i) => i);
  const { params, binding } = bind(a, included);
  const warnings: string[] = [];
  const approvals = included.filter((i) => a.steps[i].commits || extraApprovals.includes(i));

  if (a.runCount < 2) warnings.push('Only one item was recorded, so every value is treated as changing. Record at least three.');
  else if (a.runCount < 3) warnings.push('Only two items were recorded. A third makes the timings and patterns more reliable.');
  if (!approvals.length) warnings.push('No saving or sending step was recognised. Add an approval stop to any step that changes data.');
  if (a.skipped.length || a.extras.length) warnings.push('Some items were done differently. The bot follows the most common path, so check the differences first.');
  for (const i of included) if (a.steps[i].step.kind === 'paste') warnings.push('One step pastes into a page that draws its own grid, such as a spreadsheet. The bot stops there for a person.');

  const byPlace = included.filter((i) => a.steps[i].step.kind !== 'radio' && onlyPositional(a.steps[i].step.target)).map((i) => i + 1);
  if (byPlace.length) warnings.push(`Step ${byPlace.join(', ')} can only be found by position on the page. Check ${byPlace.length > 1 ? 'them' : 'it'} again if the page layout changes.`);

  const ref = (i: number, part: Slot['part']) => { const p = binding.get(`${i}:${part}`); return p ? `v[${js(p.name)}]` : null; };
  const lines: string[] = [];
  const tabs = new Set<string>();
  const popups = new Set(included.map((i) => a.steps[i].step.opensTab).filter(Boolean) as string[]);

  for (const [n, i] of included.entries()) {
    const m = a.steps[i], s = m.step;
    const tab = js(s.tab);
    const scopeOpt = s.target?.frame ? `, frame: ${js(s.target.frame)}` : '';
    lines.push('', `    // ${n + 1}. ${s.title.replace(/[\r\n\u2028\u2029]/g, ' ')}${m.seen < a.runCount ? ` (done in ${m.seen} of ${a.runCount} recordings)` : ''}`);
    const out = (l: string) => lines.push(`    ${l}`);
    const label = js(s.target?.label ?? s.title);

    if (s.kind === 'open') {
      tabs.add(s.tab);
      let addr = ref(i, 'value') ?? js(s.origin + s.path);
      if (s.start) {
        const starts = m.perRun.filter((x) => x && !x.path.includes(':id')).map((x) => x!.origin + x!.path);
        const common = starts.sort((x, y) => starts.filter((z) => z === y).length - starts.filter((z) => z === x).length)[0];
        if (!common) { addr = js(s.origin); warnings.push(`Recording began on a record page at ${s.origin}. The bot opens the home page instead, so check its first step.`); }
        else { addr = js(common); if (new Set(starts).size > 1) warnings.push(`Items began on different pages at ${s.origin}. The bot starts from ${common}.`); }
      }
      out(`await (await tab(${tab})).goto(${addr});`);
      continue;
    }
    if (!tabs.has(s.tab) && !popups.has(s.tab)) { tabs.add(s.tab); out(`await (await tab(${tab})).goto(${js(s.origin + s.path)});`); }
    if (s.kind === 'back') { out(`await (await tab(${tab})).goBack();`); continue; }
    if (s.kind === 'paste') { out(`await byHand(await tab(${tab}), 'Paste the value into the page');`); continue; }

    let find: string;
    const text = s.target?.text ? ref(i, 'text') : null;
    const row = s.target?.row ? ref(i, 'row') : null;
    if (text) {
      const roles = s.target!.role && s.target!.role !== 'cell' ? `(s) => s.getByRole(${js(s.target!.role)}, { name: ${text}, exact: true }), ` : '';
      find = `[${roles}(s) => s.getByText(${text}, { exact: true })]`;
    } else {
      find = candidates(s.target?.locators ?? []);
    }
    const opts = `{ label: ${label}${scopeOpt}${row && !text ? `, row: ${row}` : ''}${s.kind === 'upload' ? ', hidden: true' : ''} }`;
    const el = `await find(await tab(${tab}), ${find}, ${opts})`;

    if (s.kind === 'copy') {
      const p = binding.get(`${i}:value`);
      if (p?.source === 'read') out(`v[${js(p.name)}] = await read(${el});`);
      else out(p ? `// The bot takes this value from the "${p.name}" column.` : '// Nothing to do: the copied text was not used in a later step.');
      continue;
    }
    if (approvals.includes(i)) out(`await approve(v, ${js(s.title)});`);
    if (approvals.includes(i)) out('changed = true;');
    switch (s.kind) {
      case 'fill':
        if (s.secret) out(`await byHand(await tab(${tab}), ${js(`Type ${s.target?.label ?? 'the secret'} yourself`)});`);
        else out(`await (${el}).fill(${ref(i, 'value')});`);
        break;
      case 'select': out(`await (${el}).selectOption({ label: ${ref(i, 'value')} });`); break;
      case 'radio': out(`await (await find(await tab(${tab}), [(s) => s.getByRole('radio', { name: ${ref(i, 'value')}, exact: true })], ${opts})).check();`); break;
      case 'check': { const c = ref(i, 'checked'); out(`await (${el}).setChecked(${c ? `yes(${c})` : !!s.checked});`); break; }
      case 'upload': out(`await (${el}).setInputFiles(${ref(i, 'value')});`); break;
      case 'click': case 'enter': {
        const act = s.kind === 'click' ? `(${el}).click()` : `(${el}).press('Enter')`;
        const leads = m.perRun.filter(Boolean).map((x) => (x!.leadsTo ? x!.leadsTo.origin + x!.leadsTo.path : ''));
        const to = leads[0] && leads.every((l) => l === leads[0]) ? leads[0] : '';
        if (s.opensTab) { tabs.add(s.opensTab); out(`await opens(${js(s.opensTab)}, async () => ${act});`); }
        else out(`await ${act};`);
        if (to) out(`await arrive(await tab(${js(s.opensTab ?? s.tab)}), ${js(to)});`);
        else if (approvals.includes(i)) out(`await settle(await tab(${tab}));`);
        break;
      }
    }
  }

  const columns = params.filter((p) => p.source === 'column').map((p) => p.name);
  const constants = params.filter((p) => p.source === 'constant');
  const script = TEMPLATE
    .replace('__TITLE__', () => bundle.name.replace(/\*\//g, '').replace(/\s+/g, ' '))
    .replace('__COUNT__', () => String(a.runCount))
    .replace('__COLUMNS__', () => js(columns))
    .replace('__CONSTANTS__', () => constants.length ? `{\n${constants.map((c) => `  ${js(c.name)}: '', // ${c.label.replace(/[\r\n\u2028\u2029]/g, ' ')}`).join('\n')}\n}` : '{}')
    .replace('__STEPS__', () => lines.join('\n').replace(/^\n+/, ''));
  return { script, csv: columns.join(',') + '\n', params, approvals, warnings: [...new Set(warnings)] };
}

const TEMPLATE = String.raw`/*
 * __TITLE__
 * First draft, written from __COUNT__ recorded item(s). Read it through before using it on real records.
 *
 *   npm install playwright && npx playwright install chromium
 *   node bot.mjs items.csv            run every row
 *   node bot.mjs items.csv --from 12  start again at row 12
 *
 * It asks before every step that saves or sends something. Sign-ins are kept in ./replay-profile.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright';

const COLUMNS = __COLUMNS__;

// These were the same in every recording. The recorder hides values, so fill them in once.
const CONSTANTS = __CONSTANTS__;

async function runItem(v) {
  let changed = false;
  try {
__STEPS__
  } catch (e) {
    if (e instanceof Skip) throw e;
    e.changed = changed;
    throw e;
  }
}

// ---------------------------------------------------------------- helpers

class Skip extends Error {}
class Quit extends Error {}
const TIMEOUT = 15000;
const open = new Map();
const popups = new Set();
let context;

async function tab(name) {
  if (!open.has(name) || open.get(name).isClosed()) open.set(name, await context.newPage());
  return open.get(name);
}

async function opens(name, act) {
  const [page] = await Promise.all([context.waitForEvent('page', { timeout: TIMEOUT }), act()]);
  await page.waitForLoadState();
  open.set(name, page);
  popups.add(page);
}

/** Waits for exactly one match. Never guesses between two. */
async function find(page, ways, { label, row, frame, hidden }) {
  const end = Date.now() + TIMEOUT;
  let most = 0;
  do {
    most = 0;
    const scopes = frame ? page.frames().filter((f) => mask(f.url()) === frame) : [page];
    for (const scope of scopes) {
      const within = row === undefined ? scope : scope.getByRole('row').filter({ has: scope.getByText(row, { exact: true }) });
      for (const way of ways) {
        const all = hidden ? way(within) : way(within).filter({ visible: true });
        const n = await all.count().catch(() => 0);
        if (n === 1) return all;
        most = Math.max(most, n);
      }
    }
    await page.waitForTimeout(150);
  } while (Date.now() < end);
  throw new Error(most > 1 ? 'Found ' + most + ' matches for "' + label + '" and will not guess.' : 'Could not find "' + label + '" on ' + page.url());
}

async function read(el) {
  const text = await el.evaluate((n) => ('value' in n && typeof n.value === 'string' ? n.value : n.innerText));
  return text.replace(/\s+/g, ' ').trim();
}

const mask = (raw) => {
  const u = new URL(raw);
  const seg = (s) => {
    let d = s;
    try { d = decodeURIComponent(s); } catch {}
    return /^\d+$/.test(d) || /\d{3,}/.test(d) || /@|\s/.test(d) || d.length > 40 || (/^[0-9a-f-]{8,}$/i.test(d) && /\d/.test(d)) ? ':id' : s;
  };
  const hash = u.hash.startsWith('#/') ? u.hash.split('?')[0] : '';
  return u.origin + u.pathname.split('/').map(seg).join('/') + hash.split('/').map(seg).join('/');
};

/** The recording always ended up on this page, so anything else means the step failed. */
async function arrive(page, expected) {
  try {
    await page.waitForURL((u) => mask(u.href) === expected, { timeout: TIMEOUT });
  } catch {
    throw new Error('Expected to reach ' + expected + ' but stayed on ' + mask(page.url()));
  }
}

async function settle(page) {
  await page.waitForTimeout(400);
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
}

const yes = (x) => /^(y|yes|true|1|on)$/i.test(x);

// Lines are queued so piped answers are not lost between questions.
const answers = [], waiting = [];
let ended = false;
const rl = createInterface({ input: process.stdin });
rl.on('line', (l) => (waiting.length ? waiting.shift()(l) : answers.push(l)));
rl.on('close', () => { ended = true; waiting.splice(0).forEach((w) => w(null)); });
async function ask(question) {
  process.stdout.write(question);
  const line = answers.length ? answers.shift() : ended ? null : await new Promise((r) => waiting.push(r));
  if (line === null) throw new Quit('No one is here to answer, so nothing more was done.');
  return line.trim().toLowerCase();
}

async function approve(v, step) {
  console.log('\n  About to: ' + step);
  for (const [k, x] of Object.entries(v)) console.log('    ' + k + ': ' + x);
  for (;;) {
    const a = await ask('  Go ahead? [y]es, [s]kip this item, [q]uit: ');
    if (a === 'y' || a === 'yes') return;
    if (a === 's' || a === 'skip') throw new Skip();
    if (a === 'q' || a === 'quit') throw new Quit('Stopped by you.');
  }
}

async function byHand(page, what) {
  await page.bringToFront();
  await ask('\n  Your turn: ' + what + ', then press Enter here. ');
}

function parseCsv(text) {
  const rows = [[]];
  let cell = '', quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ',') { rows.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1).push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
    else cell += c;
  }
  if (quoted) throw new Error('The CSV has a quote that is never closed.');
  if (cell || rows.at(-1).length) rows.at(-1).push(cell);
  const [head = [], ...body] = rows.filter((r) => r.some((c) => c.trim()));
  const names = head.map((h) => h.trim());
  return body.map((r) => Object.fromEntries(names.map((h, i) => [h, (r[i] ?? '').trim()])));
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Tell me which file to use: node bot.mjs items.csv');
  const from = process.argv.includes('--from') ? Number(process.argv[process.argv.indexOf('--from') + 1]) : 1;
  if (!Number.isInteger(from) || from < 1) throw new Error('--from needs a row number, such as --from 12');
  const items = parseCsv(readFileSync(file, 'utf8'));
  if (!items.length) throw new Error('The CSV has no rows.');
  const missing = COLUMNS.filter((c) => !(c in items[0]));
  if (missing.length) throw new Error('The CSV is missing these columns: ' + missing.join(', '));
  const blank = Object.keys(CONSTANTS).filter((k) => CONSTANTS[k] === '');
  if (blank.length) throw new Error('Fill in these values at the top of the script first: ' + blank.join(', '));

  context = await chromium.launchPersistentContext('./replay-profile', { headless: process.env.HEADLESS === '1', viewport: null });
  const log = (row, result) => appendFileSync('bot-log.jsonl', JSON.stringify({ at: new Date().toISOString(), row, result }) + '\n');
  let done = 0, skipped = 0;
  try {
    for (let i = from - 1; i < items.length; i++) {
      console.log('\nItem ' + (i + 1) + ' of ' + items.length);
      try {
        await runItem({ ...CONSTANTS, ...Object.fromEntries(COLUMNS.map((c) => [c, items[i][c]])) });
        done++; log(i + 1, 'done'); console.log('  Done.');
      } catch (e) {
        if (e instanceof Skip) { skipped++; log(i + 1, 'skipped'); console.log('  Skipped.'); }
        else {
          log(i + 1, e instanceof Quit ? 'stopped' : e.changed ? 'failed, may have saved' : 'failed before saving');
          for (const [name, p] of open) if (!(e instanceof Quit) && !p.isClosed()) await p.screenshot({ path: 'failed-row-' + (i + 1) + '-' + name + '.png' }).catch(() => {});
          console.error('\n  Stopped at row ' + (i + 1) + ': ' + e.message);
          if (e.changed) console.error('  Something may already be saved for this row. Check it before running again.');
          else console.error('  Nothing was saved for this row. Fix the problem, then use --from ' + (i + 1) + '.');
          process.exitCode = e instanceof Quit ? 0 : 1;
          break;
        }
      }
      for (const p of popups) await p.close().catch(() => {});
      popups.clear();
    }
  } finally {
    console.log('\n' + done + ' done, ' + skipped + ' skipped.');
    await context.close();
    rl.close();
  }
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; rl.close(); });
`;
