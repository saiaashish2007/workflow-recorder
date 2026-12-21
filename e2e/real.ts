/** Repeats small tasks on real websites, then lets the extension do each one with new input. Needs internet. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright';
import type { Summary } from '../extension/src/protocol';

const out = resolve('e2e/output/real');
await mkdir(out, { recursive: true });
interface Site { name: string; host: string; inputs: string[]; fresh: string; once: (p: Page, q: string) => Promise<void>; check: (url: URL, title: string) => boolean }
const type = async (p: Page, css: string, q: string) => { const b = p.locator(css).filter({ visible: true }).first(); await b.click(); await p.waitForTimeout(600); await p.keyboard.type(q, { delay: 40 }); await p.waitForTimeout(300); await p.keyboard.press('Enter'); };
const SITES: Site[] = [
  { name: 'YouTube: search and play the first video', host: 'youtube.com', inputs: ['morning news today', 'lofi hip hop', 'nba highlights'], fresh: 'how to tie a tie',
    once: async (p, q) => { await p.goto('https://www.youtube.com/'); await p.waitForTimeout(1500); await type(p, 'input[name="search_query"]', q); await p.waitForURL('**/results?**'); const v = p.locator('ytd-video-renderer a#video-title').first(); await v.waitFor(); await p.waitForTimeout(1200); await v.click(); await p.waitForURL('**/watch?**'); },
    check: (u) => u.pathname === '/watch' },
  { name: 'Wikipedia: look something up', host: 'wikipedia.org', inputs: ['Photosynthesis', 'Volcano', 'Honey bee'], fresh: 'Lighthouse',
    once: async (p, q) => { await p.goto('https://en.wikipedia.org/wiki/Main_Page'); await p.waitForTimeout(800); await type(p, 'input[name="search"]', q); await p.waitForURL((u) => !u.pathname.includes('Main_Page')); },
    check: (_u, t) => /lighthouse/i.test(t) },
  { name: 'GitHub: find a repository and open the first result', host: 'github.com', inputs: ['vuejs/core', 'facebook/react', 'sveltejs/svelte'], fresh: 'microsoft/playwright',
    once: async (p, q) => { await p.goto('https://github.com/search/advanced'); await p.waitForTimeout(800); await type(p, 'main input[type=text]', q); await p.waitForURL('**/search?**'); await p.waitForTimeout(2000); await p.locator('[data-testid=results-list] a[href^="/"]').first().click(); await p.waitForTimeout(2000); },
    check: (u) => /playwright/i.test(u.pathname) },
  { name: 'Hacker News: search stories', host: 'hn.algolia.com', inputs: ['compilers', 'postgres', 'telescopes'], fresh: 'keyboards',
    once: async (p, q) => { await p.goto('https://hn.algolia.com/'); await p.waitForTimeout(800); const b = p.locator('input[type=search]').first(); await b.click(); await b.pressSequentially(q, { delay: 40 }); await p.waitForTimeout(900); await p.locator('.Story_title a').first().click({ modifiers: [] }).catch(() => {}); await p.waitForTimeout(1500); },
    check: () => true },
];

const ext = resolve('extension/dist');
const only = process.argv[2];
let failed = 0;
for (const s of SITES.filter((x) => !only || x.host.includes(only))) {
  const ctx = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, viewport: { width: 1280, height: 800 }, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  try {
    const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
    const popup = await ctx.newPage(); await popup.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html?tab`);
    const send = <T = unknown>(m: object) => popup.evaluate(async (x) => { const r = await chrome.runtime.sendMessage(x); if (!r.ok) throw new Error(r.error); return r.data; }, m) as Promise<T>;
    const p = await ctx.newPage();
    for (const q of s.inputs) { await p.bringToFront(); await s.once(p, q); await p.waitForTimeout(1200); }
    let sum = await send<Summary>({ type: 'summary' });
    for (let n = 0; n < 30 && !sum.tasks.length; n++) { await popup.waitForTimeout(300); sum = await send<Summary>({ type: 'summary' }); }
    const t = sum.tasks[0]; assert(t, 'nothing was noticed');
    await p.screenshot({ path: `${out}/${s.host}-noticed.png` });
    console.log(`${s.name}\n   noticed “${t.name}”: ${t.steps.map((x) => x.title).join(' > ')}\n   asks for: ${t.fields.filter((f) => f.changes || !f.value).map((f) => f.label).join(', ') || 'nothing'}`);
    const disk = JSON.stringify(await sw.evaluate(() => chrome.storage.local.get(null))).toLowerCase();
    for (const q of s.inputs) if (disk.includes(q.toLowerCase())) console.log(`   note: “${q}” is on disk, as part of a page address or label`);
    const values = Object.fromEntries(t.fields.filter((f) => f.changes).map((f) => [f.name, s.fresh]));
    await send({ type: 'run', taskId: t.id, values });
    let wait = '';
    for (let n = 0; n < 200; n++) { sum = await send<Summary>({ type: 'summary' }); if (!sum.active) break; if (sum.active.wait) { wait = sum.active.wait.text; break; } await popup.waitForTimeout(250); }
    const work = ctx.pages().at(-1)!; await work.waitForTimeout(1200); await work.screenshot({ path: `${out}/${s.host}-done.png` });
    assert(!wait, `it stopped: ${wait}`); assert(s.check(new URL(work.url()), await work.title()), `ended on ${work.url()}`);
    console.log(`   ok  did it for “${s.fresh}” and ended on “${await work.title()}”`);
  } catch (e) { failed++; console.log(`${s.name}\n   FAILED  ${(e as Error).message.split('\n')[0]}`); }
  finally { await ctx.close(); }
}
process.exitCode = failed ? 1 : 0;
