/** Installs the real extension, records real runs, then runs the bot it writes and checks what was saved. */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright';
import { analyze } from '../core/analyze';
import { generateBot, type Bot } from '../core/codegen';
import { parseBundle, type Bundle } from '../core/types';
import { billingApp, deskApp, invoices, ORDERS, ordersApp, tickets } from './apps';

const out = resolve('e2e/output');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const ok = (m: string) => console.log(`  ok  ${m}`);

const [orders, billing, desk] = await Promise.all([ordersApp(), billingApp(), deskApp()]);
const ext = resolve('extension/dist');
const ctx = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const popupUrl = `chrome-extension://${new URL(sw.url()).host}/popup.html`;
const popup = await ctx.newPage();
await popup.goto(popupUrl);
const press = async (name: string) => { await popup.reload(); await popup.getByRole('button', { name, exact: true }).first().click(); await popup.waitForTimeout(700); };
const startTask = async (name: string) => { await popup.reload(); await popup.getByLabel('What is the task?').fill(name); await popup.getByRole('button', { name: 'Start recording' }).click(); await popup.getByRole('button', { name: 'Next item' }).waitFor(); };
const save = async (index = 0): Promise<Bundle> => {
  await popup.reload();
  const [d] = await Promise.all([popup.waitForEvent('download'), popup.getByRole('button', { name: 'Save file' }).nth(index).click()]);
  return parseBundle(JSON.parse(await readFile((await d.path())!, 'utf8')));
};
let web: ChildProcess | undefined;
const think = (p: Page) => p.waitForTimeout(120 + Math.random() * 250);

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
  console.log('Copying orders into a separate billing system');
  const a = await ctx.newPage(), b = await ctx.newPage();
  await startTask('Enter orders as invoices');
  for (const [n, o] of ORDERS.slice(0, 3).entries()) {
    if (n) await press('Next item');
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
    await b.getByLabel('Terms').focus(); await b.keyboard.type('Net 30'); assert.equal(await b.getByLabel('Terms').inputValue(), '30');
    if (n === 2) await b.getByLabel('Email the customer').check(); // extra once
    await think(b);
    await b.getByRole('button', { name: 'Save invoice' }).click(); await b.waitForURL('**/saved');
  }
  await press('Finish');
  assert.equal(invoices.length, 3);
  assert.deepEqual(invoices.map((i) => i.customer), ORDERS.slice(0, 3).map((o) => o.customer), 'clipboard worked while recording');
  const bundle = await save();
  await writeFile(`${out}/orders.recording.json`, JSON.stringify(bundle, null, 2));

  const stored = JSON.stringify(await sw.evaluate(() => chrome.storage.local.get(null))) + JSON.stringify(bundle);
  for (const o of ORDERS.slice(0, 3)) for (const v of Object.values(o)) assert(!stored.includes(v), `"${v}" was stored`);
  assert(!stored.includes('Net 30'));
  assert(!JSON.stringify(bundle).includes('secret'));
  ok('no typed, copied or clicked business values in storage or in the export');

  const an = analyze(bundle);
  console.log(an.steps.map((m, i) => `      ${i + 1}. ${m.step.title} [${m.seen}/3]${m.commits ? ' *approval*' : ''}`).join('\n'));
  console.log('      transfers:', an.transfers.map((t) => `${t.from}→${t.to} ${t.how} ${t.runs}`).join(', '));
  assert.equal(an.runCount, 3);
  assert(an.transfers.some((t) => t.to === 'Customer' && t.fromApp !== t.toApp && t.runs === 3));
  assert(an.extras.some((v) => /Email the customer/.test(v.title) && v.runs.join() === '3'));
  assert(an.skipped.some((v) => /Billing email/.test(v.title) && v.runs.join() === '2'));
  assert.deepEqual(an.steps.filter((m) => m.commits).map((m) => m.step.title), ['Click “Save invoice”']);
  ok('found the repeated entry, the extra step, the skipped step and the one saving step');

  const bot = generateBot(bundle);
  console.log('      params:', bot.params.map((p) => `${p.name}(${p.source})`).join(', '));
  const cols = bot.csv.trim().split(',');
  assert.deepEqual(cols, ['order_reference']);
  assert(bot.params.some((p) => p.name === 'terms' && p.source === 'constant'));
  const missing = await runBot('unfilled', bot, 'order_reference\nSO-7004\n', '');
  assert(missing.code === 1 && /Fill in these values.*terms/.test(missing.text));
  const done = await runBot('orders', bot, `order_reference\n${ORDERS.slice(3).map((o) => o.id).join('\n')}\n`, 'y\ns\ny\n', { terms: 'Net 30' });
  assert.equal(done.code, 0, done.text);
  assert.deepEqual(invoices.slice(3).map((i) => ({ ...i })), [ORDERS[3], ORDERS[5]].map((o) => ({ customer: o.customer, email: o.email, amount: o.amount, reference: o.id, terms: '30' })));
  ok('bot entered two unseen orders exactly and left the skipped one alone');
  const before = invoices.length;
  const silent = await runBot('no-answer', bot, 'order_reference\nSO-7005\n', '', { terms: 'Net 30' });
  assert(invoices.length === before && /nothing more was done/.test(silent.text));
  const wrong = await runBot('bad-row', bot, 'order_reference\nSO-9999\n', 'y\n', { terms: 'Net 30' });
  assert(wrong.code === 1 && invoices.length === before && /Nothing was saved for this row/.test(wrong.text), wrong.text);
  ok('bot saves nothing without an answer or when a record does not exist');

  console.log('Working through a single-page help desk');
  await startTask('Close help desk tickets');
  const d = await ctx.newPage();
  const plan = [['T-11', 'Closed', 'Reset the password', '12'], ['T-12', 'Waiting', 'Asked for a screenshot', '7'], ['T-13', 'Closed', 'Replaced the cable', '31']];
  for (const [n, [id, status, note, mins]] of plan.entries()) {
    if (n) await press('Next item');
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
  await press('Finish');
  const db = await save();
  await writeFile(`${out}/desk.recording.json`, JSON.stringify(db, null, 2));
  const da = analyze(db), dbot = generateBot(db);
  console.log(da.steps.map((m, i) => `      ${i + 1}. ${m.step.title} [${m.seen}/3]${m.commits ? ' *approval*' : ''}`).join('\n'));
  console.log('      params:', dbot.params.map((p) => `${p.name}(${p.source})`).join(', '), dbot.warnings);
  assert.equal(da.steps.length, 10); assert.deepEqual([...da.extras, ...da.skipped, ...dbot.warnings], []);
  const values: Record<string, string> = { ticket: 'T-15', new_status: 'Waiting', reply: 'Ordered a part, due "Friday"', minutes_spent: '44' };
  const dc = dbot.csv.trim().split(',');
  assert.deepEqual([...dc].sort(), Object.keys(values).sort());
  const search = dbot.params.find((p) => p.source === 'constant')!;
  const dr = await runBot('desk', dbot, `${dc.join(',')}\n${dc.map((c) => `"${values[c].replace(/"/g, '""')}"`).join(',')}\n`, 'y\n'.repeat(dbot.approvals.length), { [search.name]: 'open' });
  assert.equal(dr.code, 0, dr.text);
  assert.deepEqual({ ...tickets[4] }, { id: 'T-15', who: 'Eli West', status: 'Waiting', note: values.reply, minutes: '44' });
  assert.equal(tickets[3].status, 'Open');
  ok('bot handled row buttons, radio, rich text, iframe, new tab and a fetch save');
  console.log('Opening the report from the extension');
  const port = 3299;
  assert(!(await fetch(`http://localhost:${port}`).then(() => true, () => false)), `port ${port} is already in use; stop that server first`);
  web = spawn('npx', ['next', 'start', '-p', String(port)], { stdio: 'ignore', detached: true });
  for (let n = 0; ; n++) { if (await fetch(`http://localhost:${port}`).then((r) => r.ok, () => false)) break; assert(n < 60, 'report app did not start'); await new Promise((r) => setTimeout(r, 250)); }
  await popup.reload();
  await popup.setViewportSize({ width: 340, height: 520 });
  await popup.screenshot({ path: `${out}/popup.png` });
  await popup.getByText('Report address').click(); await popup.getByLabel('Where the report app is running').fill(`http://localhost:${port}`); await popup.getByRole('button', { name: 'Save address' }).click(); await popup.waitForTimeout(300);
  const [rep] = await Promise.all([ctx.waitForEvent('page'), popup.getByRole('button', { name: 'Open report' }).nth(1).click()]);
  const problems: string[] = [];
  rep.on('pageerror', (e) => problems.push(e.message)); rep.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await rep.getByRole('heading', { name: 'Enter orders as invoices' }).waitFor();
  const [dl] = await Promise.all([rep.waitForEvent('download'), rep.getByRole('button', { name: 'Download bot' }).click()]);
  assert.equal(await readFile((await dl.path())!, 'utf8'), bot.script);
  assert(await rep.getByLabel('Ask before step 12').isDisabled());
  await rep.getByLabel('Ask before step 5').check();
  await rep.getByLabel('Cost to build').fill('5000');
  await rep.setViewportSize({ width: 1200, height: 900 }); await rep.screenshot({ path: `${out}/report.png`, fullPage: true });
  await rep.setViewportSize({ width: 390, height: 844 });
  assert(await rep.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll on a phone');
  await rep.screenshot({ path: `${out}/report-phone.png` });
  await rep.reload(); await rep.getByRole('heading', { name: 'Enter orders as invoices' }).waitFor();
  await rep.getByRole('button', { name: 'Open another' }).click();
  await rep.setViewportSize({ width: 1200, height: 900 }); await rep.screenshot({ path: `${out}/start.png` });
  await rep.getByRole('button', { name: 'Open the sample' }).click(); await rep.getByText('This is a sample').waitFor();
  assert.deepEqual(problems, []);
  ok('extension handed the recording to the report, which gave back the same bot');
  console.log('\nAll end-to-end checks passed.');
} finally {
  await ctx.close();
  if (web?.pid) try { process.kill(-web.pid); } catch { /* already stopped */ }
  for (const s of [orders, billing, desk]) { s.server.closeAllConnections(); s.server.close(); }
}
