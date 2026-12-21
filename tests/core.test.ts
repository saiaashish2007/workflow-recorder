import { describe, expect, it } from 'vitest';
import { align, analyze } from '../core/analyze';
import { generateBot } from '../core/codegen';
import { looseForm, maskUrl, maskValue, scrub } from '../core/mask';
import { roi } from '../core/roi';
import { buildSteps } from '../core/steps';
import { parseBundle, type Bundle, type RecordedEvent } from '../core/types';

const o = 'https://app.test';
const val = (s: string) => maskValue('k', s);
const target = (label: string, role = 'textbox') => ({ tag: 'input', role, label, locators: [{ by: 'role' as const, role, name: label }, { by: 'css' as const, value: `#${label.replace(/\W/g, '')}` }] });
const ev = (kind: RecordedEvent['kind'], t: number, rest: Partial<RecordedEvent> = {}): RecordedEvent => ({ kind, t, tab: 'tab1', origin: o, path: '/new', ...rest });
const fill = async (t: number, label: string, v: string, rest: Partial<RecordedEvent> = {}) => ev('fill', t, { target: target(label), value: await val(v), ...rest });
const click = (t: number, label: string, role = 'button') => ev('click', t, { target: target(label, role) });
const bundle = (...runs: RecordedEvent[][]): Bundle => ({ format: 'workflow-recorder', version: 1, name: 'Test', exportedAt: 0, runs: runs.map((events, i) => ({ id: String(i), startedAt: 0, endedAt: 60_000, events })) });

describe('masking', () => {
  it('hides ids and query values in addresses', () => {
    expect(maskUrl('https://a.test/customers/48213/edit?email=x@y.z')).toEqual({ origin: 'https://a.test', path: '/customers/:id/edit', masked: true });
    expect(maskUrl('https://a.test/#/orders/77?x=1').path).toBe('/#/orders/:id');
    expect(maskUrl('https://a.test/invoices/new').masked).toBe(false);
  });
  it('matches the same amount in different formats but keeps the exact hash distinct', async () => {
    const [a, b] = await Promise.all([val('$1,200.00'), val('1200')]);
    expect(a.loose).toBe(b.loose);
    expect(a.fp).not.toBe(b.fp);
    expect(looseForm(' ACME  Co ')).toBe('acme co');
  });
  it('gives different hashes under different keys', async () => {
    expect((await maskValue('one', 'Acme')).fp).not.toBe((await maskValue('two', 'Acme')).fp);
  });
  it('removes emails and long numbers from labels', () => expect(scrub('Order 48213 for jo@x.co')).toBe('Order # for …'));
});

describe('steps', () => {
  const steps = (events: RecordedEvent[]) => buildSteps({ id: 'r', startedAt: 0, endedAt: 1e6, events });
  it('counts a long gap as waiting and typing as work', async () => {
    const [a, b] = steps([await fill(5_000, 'Name', 'x'), await fill(400_000, 'Note', 'long', { startedAt: 200_000 })]);
    expect([a.activeMs, a.waitMs]).toEqual([5_000, 0]);
    expect([b.activeMs, b.waitMs]).toEqual([200_000, 195_000]);
  });
  it('merges a correction into the later entry', async () => {
    const s = steps([await fill(1000, 'Name', 'x'), await fill(2000, 'City', 'y'), await fill(3000, 'Name', 'z')]);
    expect(s.map((x) => x.target!.label)).toEqual(['City', 'Name']);
    expect(s[1].corrections).toBe(1);
  });
  it('treats a posted form as a save whatever the button says, and a search as harmless', () => {
    expect(steps([click(1, 'Go'), ev('submit', 2, { method: 'post' })])[0].commits).toBe(true);
    expect(steps([click(1, 'Go'), ev('submit', 2, { method: 'get' })])[0].commits).toBe(false);
    expect(steps([click(1, 'Search orders')])[0].commits).toBe(false);
    expect(steps([click(1, 'Send payment')])[0].commits).toBe(true);
  });
  it('folds the click a browser fires for Enter into one step', () => {
    const s = steps([ev('enter', 100, { target: target('Total') }), { ...click(101, 'Save'), viaKeyboard: true }, ev('submit', 102, { method: 'post' })]);
    expect(s).toHaveLength(1);
    expect(s[0].commits).toBe(true);
  });
});

describe('comparing runs', () => {
  it('aligns with insertions and deletions', () => {
    expect(align(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual({ map: [0, -1, 2], distance: 2 });
    expect(align([], ['a']).distance).toBe(1);
  });
  it('recognises steps done in another order', async () => {
    const a = [await fill(1, 'Name', 'p'), await fill(2, 'City', 'q'), click(3, 'Save')];
    const r = analyze(bundle(a, a, [await fill(1, 'City', 'q'), await fill(2, 'Name', 'p'), click(3, 'Save')]));
    expect(r.extras).toEqual([]);
    expect(r.skipped).toEqual([]);
    expect(r.steps.some((s) => s.reordered)).toBe(true);
  });
});

describe('bot', () => {
  it('shares a column for a value entered twice, and separates fixed values', async () => {
    const run = async (n: string) => [await fill(1, 'Name', n), await fill(2, 'Ship to', n), await fill(3, 'Region', 'North'), click(4, 'Save')];
    const b = generateBot(bundle(await run('Acme'), await run('Bolt'), await run('Crane')));
    expect(b.csv).toBe('name\n');
    expect(b.params.find((p) => p.name === 'region')!.source).toBe('constant');
    expect(b.approvals).toEqual([3]);
  });
  it('does not join short values that happen to match', async () => {
    const run = async (n: string) => [await fill(1, 'Quantity', n), await fill(2, 'Boxes', n), click(3, 'Save')];
    expect(generateBot(bundle(await run('1'), await run('2'))).csv).toBe('quantity,boxes\n');
  });
  it('never fills a secret, and warns when nothing is gated', async () => {
    const b = generateBot(bundle([ev('fill', 1, { target: target('Password'), secret: true })]));
    expect(b.script).toContain('Type Password yourself');
    expect(b.csv).toBe('\n');
    expect(b.warnings.join()).toMatch(/No saving or sending step/);
  });
  it('keeps hostile labels and names inside strings', () => {
    const evil = `x"); process.exit(9); ("\n*/ process.exit(9) //`;
    const b = bundle([click(1, evil)]); b.name = '*/ process.exit(9) /*';
    const { script } = generateBot(b);
    const code = script.replace(/"(?:[^"\\\n]|\\.)*"/g, '""').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(code).not.toContain('process.exit(9)');
  });
});

describe('cost', () => {
  it("matches the worked example in Soren's guide", () => {
    const r = roi({ minutesPerItem: 30, itemsPerMonth: 200, hourlyCost: 46.89, reviewMinutes: 0, coverage: 100, buildCost: 0, monthlyCost: 0, months: 12 });
    expect(r.hoursSaved).toBe(100);
    expect(Math.round(r.valuePerMonth)).toBe(4689);
    expect(r.roi).toBeNull();
  });
  it('says when it never pays back', () => {
    const r = roi({ minutesPerItem: 1, itemsPerMonth: 10, hourlyCost: 30, reviewMinutes: 1, coverage: 100, buildCost: 500, monthlyCost: 50, months: 12 });
    expect(r.neverPaysBack).toBe(true);
    expect(r.paybackMonths).toBeNull();
  });
});

it('rejects files that are not recordings', () => {
  expect(() => parseBundle({})).toThrow(/not a Workflow Recorder file/);
  expect(() => parseBundle(bundle([]))).toThrow(/no steps/);
});
