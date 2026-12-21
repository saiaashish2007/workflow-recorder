/**
 * Installs the real extension and just works, without pressing anything in it. Then checks that it noticed
 * the repeated tasks, does them correctly itself, asks before saving, and stored no business values.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright';
import { analyze } from '../core/analyze';
import { generateBot, type Bot } from '../core/codegen';
import { parseBundle } from '../core/types';
import type { Summary, TaskView } from '../extension/src/protocol';
import { billingApp, deskApp, invoices, ORDERS, ordersApp, tickets } from './apps';

const out = resolve('e2e/output');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const ok = (m: string) => console.log(`  ok  ${m}`);

const [orders, billing, desk] = await Promise.all([ordersApp(), billingApp(), deskApp()]);
const ext = resolve('extension/dist');
const ctx = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const home = `chrome-extension://${new URL(sw.url()).host}`;
let web: ChildProcess | undefined;
const think = (p: Page) => p.waitForTimeout(120 + Math.random() * 250);

const popup = await ctx.newPage();
await popup.goto(`${home}/popup.html?tab`);
const send = <T = unknown>(m: object) => popup.evaluate(async (x) => { const r = await chrome.runtime.sendMessage(x); if (!r.ok) throw new Error(r.error); return r.data; }, m) as Promise<T>;
const summary = () => send<Summary>({ type: 'summary' });
async function until<T>(what: string, fn: () => Promise<T | undefined | false | null>, ms = 20_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) { const v = await fn(); if (v) return v; }
  throw new Error(`Timed out: ${what}. ${JSON.stringify((await summary()).active)}`);
}
const waiting = (kind: string) => until(`waiting for ${kind}`, async () => { const a = (await summary()).active; return a?.wait?.kind === kind && a; });
const finished = () => until('the task to finish', async () => !(await summary()).active);
const show = (t: TaskView) => { console.log(`      “${t.name}”, noticed ${t.count} times`); t.steps.forEach((s, i) => console.log(`      ${i + 1}. ${s.title}${s.ask ? ' *asks*' : ''}`)); console.log('      needs:', t.fields.map((f) => `${f.label}${f.changes ? ' (changes)' : ` = ${f.value}`}`).join(', ')); };

async function runBot(dir: string, bot: Bot, csv: string, input: string, constants: Record<string, string> = {}) {
  await mkdir(`${out}/${dir}`, { recursive: true });
  let script = bot.script;
  for (const [k, v] of Object.entries(constants)) script = script.replace(`"${k}": ''`, `"${k}": ${JSON.stringify(v)}`);
  await writeFile(`${out}/${dir}/bot.mjs`, script);
  await writeFile(`${out}/${dir}/items.csv`, csv);
  const p = spawn('node', ['bot.mjs', 'items.csv'], { cwd: `${out}/${dir}`, env: { ...process.env, HEADLESS: '1' } });
  let text = '';
  p.stdout.on('data', (d) => (text += d)); p.stderr.on('data', (d) => (text += d));
  p.stdin.end(input);
  const code = await new Promise<number | null>((r) => p.on('close', r));
  await writeFile(`${out}/${dir}/output.txt`, text);
  return { code, text };
}

try {
  const welcome = await until('the welcome page', async () => ctx.pages().find((p) => p.url() === `${home}/welcome.html`));
  await welcome.setViewportSize({ width: 1280, height: 800 }); await welcome.waitForTimeout(300);
  await welcome.screenshot({ path: `${out}/welcome.png` }); await welcome.close();
  await popup.setViewportSize({ width: 380, height: 440 }); await popup.getByText('Just work as usual.').waitFor(); await popup.screenshot({ path: `${out}/popup-empty.png` });
  ok('ready straight after installing, with nothing to set up');

  console.log('Copying orders into a separate billing system, as usual');
  const a = await ctx.newPage(), b = await ctx.newPage();
  await b.setViewportSize({ width: 1280, height: 800 });
  for (const [n, o] of ORDERS.slice(0, 3).entries()) {
    const copy = async (id: string, field: string) => {
      await a.bringToFront(); await think(a);
      await a.locator(id).click({ clickCount: 3 }); await a.keyboard.press('ControlOrMeta+c');
      await b.bringToFront(); await think(b);
      await b.getByLabel(field, { exact: true }).click(); await b.keyboard.press('ControlOrMeta+v');
    };
    await a.bringToFront(); await a.goto(`${orders.url}/orders`); await think(a);
    await a.getByRole('link', { name: o.id }).click(); await a.waitForURL('**/orders/SO-*');
    await b.bringToFront(); await b.goto(`${billing.url}/invoices/new`);
    await copy('#customer', 'Customer');
    if (n !== 1) await copy('#email', 'Billing email'); // skipped once
    await copy('#total', 'Amount');
    await b.getByLabel('Order reference').pressSequentially(o.id, { delay: 25 });
    await b.getByLabel('Terms').focus(); await b.keyboard.type('Net 30');
    if (n === 2) await b.getByLabel('Email the customer').check(); // extra once
    await think(b);
    await b.getByRole('button', { name: 'Save invoice' }).click(); await b.waitForURL('**/saved');
    if (n < 2) { await b.waitForTimeout(2000); assert.equal((await summary()).tasks.length, 0, 'too early to call it a task'); }
  }
  const task = await until('the task to be noticed', async () => (await summary()).tasks[0]);
  await b.waitForTimeout(500); await b.screenshot({ path: `${out}/noticed.png` });
  show(task);
  assert.equal((await summary()).tasks.length, 1);
  assert.equal(task.name, `Save invoice on ${new URL(billing.url).host}`);
  assert.deepEqual(task.steps.filter((s) => s.ask).map((s) => s.title), ['Click “Save invoice”']);
  assert.deepEqual(task.fields.map((f) => [f.name, f.changes, f.value]), [['order_reference', true, ''], ['terms', false, 'Net 30']]);
  ok('noticed after the third time, despite a skipped step and an extra one');

  const disk = JSON.stringify(await sw.evaluate(() => chrome.storage.local.get(null)));
  for (const o of ORDERS.slice(0, 3)) for (const v of Object.values(o)) assert(!disk.includes(v), `"${v}" was written to disk`);
  assert(!disk.includes('Net 30'));
  ok('no typed, copied or clicked business value was written to disk');

  console.log('Letting the extension do it');
  await popup.bringToFront(); await popup.reload();
  await popup.setViewportSize({ width: 380, height: 640 });
  await popup.getByText('asks you').waitFor(); await popup.screenshot({ path: `${out}/popup-task.png` });
  await popup.getByRole('button', { name: /^Do it/ }).click();
  await popup.getByLabel('Order reference').fill(ORDERS[3].id); await popup.screenshot({ path: `${out}/popup-ask.png` });
  await popup.getByRole('button', { name: 'Start' }).click();
  await waiting('ask');
  assert.equal(invoices.length, 3, 'nothing is saved before the yes');
  const work = ctx.pages().at(-1)!; await work.waitForTimeout(500); await work.screenshot({ path: `${out}/asks.png` });
  // The page itself cannot say yes.
  await work.evaluate(() => { for (const e of document.querySelectorAll('html > div')) { e.dispatchEvent(new MouseEvent('click', { bubbles: true })); (e.shadowRoot?.querySelector('button.main') as HTMLElement | null)?.click(); } });
  await work.waitForTimeout(500); assert.equal(invoices.length, 3);
  // Press the real button on the card.
  const box = work.viewportSize()!;
  await work.mouse.click(box.width - 20 - 340 + 60, box.height - 20 - 18 - 18);
  await finished();
  assert.equal(invoices.length, 4);
  const want = (o: (typeof ORDERS)[number]) => ({ customer: o.customer, email: o.email, amount: o.amount, reference: o.id, terms: '30' });
  assert.deepEqual({ ...invoices[3] }, want(ORDERS[3]));
  ok('entered an order it had never seen, exactly, after one yes');

  await send({ type: 'run', taskId: task.id, values: { order_reference: ORDERS[4].id } });
  await waiting('ask'); await send({ type: 'answer', runId: (await summary()).active!.id, answer: 'stop' }); await popup.waitForTimeout(800);
  assert(invoices.length === 4 && !(await summary()).active);
  await send({ type: 'run', taskId: task.id, values: { order_reference: 'SO-9999' } });
  const stuck = await waiting('hand'); assert.match(stuck.wait!.text, /couldn’t do it/);
  await send({ type: 'answer', runId: stuck.id, answer: 'stop' }); assert.equal(invoices.length, 4);
  await send({ type: 'run', taskId: task.id, values: {} });
  const blank = await waiting('hand'); assert.match(blank.wait!.text, /Open the matching item/);
  const hand = ctx.pages().at(-1)!; await hand.getByRole('link', { name: ORDERS[5].id }).click(); await hand.waitForURL('**/orders/SO-*');
  await send({ type: 'answer', runId: blank.id, answer: 'go' });
  const ref = await waiting('hand'); assert.match(ref.wait!.text, /Order reference/);
  await ctx.pages().at(-1)!.getByLabel('Order reference').fill(ORDERS[5].id); await send({ type: 'answer', runId: ref.id, answer: 'go' });
  await waiting('ask'); await send({ type: 'answer', runId: ref.id, answer: 'go' }); await finished();
  assert.deepEqual({ ...invoices[4] }, want(ORDERS[5]));
  ok('saves nothing when stopped or stuck, and hands over blank steps then carries on');

  const bundle = parseBundle(await send({ type: 'export', taskId: task.id }));
  await writeFile(`${out}/orders.recording.json`, JSON.stringify(bundle, null, 2));
  const an = analyze(bundle);
  assert.equal(an.runCount, 3);
  assert(an.transfers.some((t) => t.to === 'Customer' && t.fromApp !== t.toApp && t.runs === 3));
  assert(an.extras.some((v) => /Email the customer/.test(v.title) && v.runs.join() === '3'));
  assert(an.skipped.some((v) => /Billing email/.test(v.title) && v.runs.join() === '2'));
  const bot = generateBot(bundle);
  assert.equal(bot.csv, 'order_reference\n');
  const n0 = invoices.length;
  const done = await runBot('orders', bot, 'order_reference\nSO-7004\nSO-7005\n', 'y\ns\n', { terms: 'Net 30' });
  assert.equal(done.code, 0, done.text); assert.equal(invoices.length, n0 + 1); assert.deepEqual({ ...invoices[n0] }, want(ORDERS[3]));
  ok('the report and the downloadable script still agree with what happened');

  console.log('Working through a single-page help desk, as usual');
  const d = await ctx.newPage();
  const plan = [['T-11', 'Closed', 'Reset the password', '12'], ['T-12', 'Waiting', 'Asked for a screenshot', '7'], ['T-13', 'Closed', 'Replaced the cable', '31']];
  for (const [id, status, note, mins] of plan) {
    await d.bringToFront(); await d.goto(`${desk.url}/desk`); await think(d);
    await d.getByPlaceholder('Find tickets').fill('open'); await d.keyboard.press('Enter'); await d.waitForURL('**/desk?q=open');
    const [g] = await Promise.all([ctx.waitForEvent('page'), d.getByRole('link', { name: 'Reply guide' }).click()]);
    await g.getByRole('button').click(); await think(g); await g.close(); await d.bringToFront();
    await d.getByRole('row', { name: id }).getByRole('button', { name: 'Edit' }).click();
    await d.getByLabel(status).check();
    await d.locator('#note').click(); await d.keyboard.type(note);
    await d.frameLocator('iframe').getByLabel('Minutes spent').pressSequentially(mins);
    await d.getByRole('button', { name: 'Update ticket' }).click(); await d.locator('dialog').waitFor({ state: 'hidden' });
    await think(d);
  }
  const t2 = await until('the second task', async () => (await summary()).tasks.find((t) => t.id !== task.id));
  show(t2);
  const values = { ticket: 'T-15', new_status: 'Waiting', reply: 'Ordered a part, due "Friday"', minutes_spent: '44' };
  assert.deepEqual(t2.fields.filter((f) => f.changes).map((f) => f.name).sort(), Object.keys(values).sort());
  await send({ type: 'run', taskId: t2.id, values });
  await waiting('ask'); assert.equal(tickets[4].status, 'Open');
  await send({ type: 'answer', runId: (await summary()).active!.id, answer: 'go' }); await finished();
  assert.deepEqual({ ...tickets[4] }, { id: 'T-15', who: 'Eli West', status: 'Waiting', note: values.reply, minutes: '44' });
  assert.equal(tickets[3].status, 'Open');
  ok('handled row buttons, radio, rich text, iframe, new tab and a background save');

  console.log('Showing it once, every day, pausing and forgetting');
  const e = await ctx.newPage(); await e.bringToFront();
  await send({ type: 'teach' });
  await e.goto(`${billing.url}/invoices/new`); await e.getByLabel('Customer', { exact: true }).fill('Once Ltd'); await e.getByLabel('Amount').fill('5'); await e.getByRole('button', { name: 'Save invoice' }).click(); await e.waitForURL('**/saved');
  const id = await send<string>({ type: 'taught' });
  const once = (await summary()).tasks.find((t) => t.id === id)!; show(once);
  await send({ type: 'run', taskId: id, values: { customer: 'Twice Ltd', amount: '6' } });
  await waiting('ask'); await send({ type: 'answer', runId: (await summary()).active!.id, answer: 'go' }); await finished();
  assert.deepEqual([invoices.at(-1)!.customer, invoices.at(-1)!.amount], ['Twice Ltd', '6']);
  ok('learned a task from a single example');
  await send({ type: 'daily', taskId: id, minutes: 600 });
  const when = await sw.evaluate(async (x) => (await chrome.alarms.get(`daily:${x}`))?.scheduledTime, id);
  assert(when && when > Date.now() && new Date(when).getHours() === 10);
  await send({ type: 'pause', paused: true }); const seen = (await summary()).noticed;
  await e.goto(`${billing.url}/invoices/new`); await e.getByLabel('Customer', { exact: true }).fill('Hidden'); await e.waitForTimeout(700);
  assert.equal((await summary()).noticed, seen); await send({ type: 'pause', paused: false });
  ok('daily time is set, and nothing is noticed while switched off');

  console.log('Opening the report from the extension');
  const port = 3299;
  assert(!(await fetch(`http://localhost:${port}`).then(() => true, () => false)), `port ${port} is already in use; stop that server first`);
  web = spawn('npx', ['next', 'start', '-p', String(port)], { stdio: 'ignore', detached: true });
  await until('the site to start', () => fetch(`http://localhost:${port}`).then((r) => r.ok, () => false));
  await send({ type: 'reportUrl', url: `http://localhost:${port}` });
  const [rep] = await Promise.all([ctx.waitForEvent('page'), send({ type: 'report', taskId: task.id })]);
  const problems: string[] = [];
  rep.on('pageerror', (x) => problems.push(x.message)); rep.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await rep.getByRole('heading', { name: task.name }).waitFor();
  const [dl] = await Promise.all([rep.waitForEvent('download'), rep.getByRole('button', { name: 'Download script' }).click()]);
  assert.equal(await readFile((await dl.path())!, 'utf8'), bot.script);
  await rep.setViewportSize({ width: 1280, height: 900 }); await rep.screenshot({ path: `${out}/report.png`, fullPage: true });
  for (const path of ['', '/privacy']) {
    const p = await ctx.newPage(); p.on('pageerror', (x) => problems.push(x.message));
    await p.goto(`http://localhost:${port}${path}`); if (!path) { await p.evaluate(() => localStorage.clear()); await p.reload(); }
    await p.setViewportSize({ width: 1360, height: 850 }); await p.waitForTimeout(900); await p.screenshot({ path: `${out}/site${path.replace('/', '-')}.png`, fullPage: true });
    await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(300);
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll on a phone');
    await p.screenshot({ path: `${out}/site${path.replace('/', '-')}-phone.png`, fullPage: true });
    if (!path) { await p.getByRole('button', { name: 'See a sample report' }).click(); await p.getByText('This is a sample').waitFor(); }
  }
  assert.deepEqual(problems, []);
  await send({ type: 'forget' }); const left = await sw.evaluate(() => chrome.storage.local.get(null));
  assert(!left.log && !left.tasks); ok('report opens, the site works on a phone, and “Forget it all” leaves nothing');
  console.log('\nAll end-to-end checks passed.');
} finally {
  await ctx.close();
  if (web?.pid) try { process.kill(-web.pid); } catch { /* already stopped */ }
  for (const s of [orders, billing, desk]) { s.server.closeAllConnections(); s.server.close(); }
}
