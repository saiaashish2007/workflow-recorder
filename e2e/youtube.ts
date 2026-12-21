/** Records a small daily habit on the real YouTube, then has the generated bot repeat it. Needs internet. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { analyze } from '../core/analyze';
import { generateBot } from '../core/codegen';
import { parseBundle } from '../core/types';

const out = resolve('e2e/output/youtube');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const ext = resolve('extension/dist');
const ctx = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, viewport: { width: 1280, height: 800 }, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
try {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const popup = await ctx.newPage();
  await popup.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  const press = async (name: string) => { await popup.reload(); await popup.getByRole('button', { name, exact: true }).first().click(); await popup.waitForTimeout(700); };
  const page = await ctx.newPage();
  await popup.getByLabel('What is the task?').fill('Morning YouTube check');
  await popup.getByRole('button', { name: 'Start recording' }).click();
  await popup.getByRole('button', { name: 'Next item' }).waitFor();
  const chosen: string[] = [];
  const searches = ['morning news today', 'lofi hip hop', 'nba highlights'];
  for (const [n, q] of searches.entries()) {
    if (n) await press('Next item');
    await page.bringToFront();
    await page.goto('https://www.youtube.com/');
    const box = page.locator('input[name="search_query"]').first();
    await box.click(); await page.waitForTimeout(1500);
    await box.pressSequentially(q, { delay: 60 });
    await page.keyboard.press('Enter');
    await page.waitForURL('**/results?**');
    const video = page.locator('ytd-video-renderer a#video-title').first();
    await video.waitFor(); await page.waitForTimeout(1500);
    await page.screenshot({ path: `${out}/run${n + 1}.png` });
    chosen.push((await video.innerText()).trim());
    await video.click(); await page.waitForURL('**/watch?**'); await page.waitForTimeout(1500);
  }
  await press('Finish');
  await popup.reload();
  const [d] = await Promise.all([popup.waitForEvent('download'), popup.getByRole('button', { name: 'Save file' }).click()]);
  const text = await readFile((await d.path())!, 'utf8');
  await writeFile(`${out}/youtube.recording.json`, text);
  const bundle = parseBundle(JSON.parse(text));
  const a = analyze(bundle), bot = generateBot(bundle);
  console.log(a.steps.map((m, i) => `${i + 1}. ${m.step.title} [${m.seen}/3]`).join('\n'));
  console.log('extras', a.extras.map((x) => x.title), 'params', bot.params, 'warnings', bot.warnings, 'csv', bot.csv);
  await writeFile(`${out}/bot.mjs`, bot.script);
  for (const q of [...searches, ...chosen]) assert(!text.toLowerCase().includes(q.toLowerCase()), `"${q}" was stored`);
  assert.deepEqual(a.steps.map((m) => [m.step.kind, m.seen]), [['open', 3], ['fill', 3], ['enter', 3], ['click', 3]]);
  console.log('ok  same four steps found every time; no search or video title was stored');

  // A search the recorder never saw.
  await page.goto('https://www.youtube.com/results?search_query=' + encodeURIComponent('how to tie a tie'));
  const next = page.locator('ytd-video-renderer a#video-title').first(); await next.waitFor();
  const name = ((await next.getAttribute('aria-label')) ?? (await next.innerText())).replace(/\s+/g, ' ').trim();
  const row: Record<string, string> = { search: 'how to tie a tie' };
  const cols = bot.csv.trim().split(',');
  await writeFile(`${out}/items.csv`, bot.csv + cols.map((c) => `"${(row[c] ?? name).replace(/"/g, '""')}"`).join(',') + '\n');
  const p = spawn('node', ['bot.mjs', 'items.csv'], { cwd: out, env: { ...process.env, HEADLESS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; p.stdout.on('data', (x) => (log += x)); p.stderr.on('data', (x) => (log += x));
  const code = await new Promise((r) => p.on('close', r));
  console.log(log);
  assert(code === 0 && /1 done, 0 skipped/.test(log));
  console.log('ok  the bot searched and opened the right video by itself');

  // Opening a site and doing nothing else is still a run.
  await popup.reload(); await popup.getByLabel('What is the task?').fill('Just open YouTube'); await popup.getByRole('button', { name: 'Start recording' }).click(); await popup.getByRole('button', { name: 'Next item' }).waitFor();
  const visit = await ctx.newPage(); await visit.goto('https://www.youtube.com/'); await visit.waitForTimeout(800);
  await press('Finish'); await popup.reload();
  await popup.getByText('1 item recorded').waitFor({ timeout: 5000 });
  const [d2] = await Promise.all([popup.waitForEvent('download'), popup.getByRole('button', { name: 'Save file' }).first().click()]);
  const only = analyze(parseBundle(JSON.parse(await readFile((await d2.path())!, 'utf8'))));
  console.log('visit only:', only.steps.map((m) => m.step.title));
  assert.equal(only.steps.length, 1);
  console.log('ok  a visit with no clicks is kept');
} finally { await ctx.close(); }
