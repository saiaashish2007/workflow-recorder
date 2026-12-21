import { describe, expect, it } from 'vitest';
import { findTasks, similarity, usualTime } from '../core/detect';
import { maskValue } from '../core/mask';
import { makePlan } from '../core/plan';
import type { RecordedEvent } from '../core/types';

const o = 'https://crm.test';
let t = new Date(2026, 5, 1, 9).getTime();
const ev = (kind: RecordedEvent['kind'], rest: Partial<RecordedEvent> = {}): RecordedEvent => ({ kind, t: (t += 2000), tab: 'x9', origin: o, path: '/new', ...rest });
const target = (label: string, role = 'textbox') => ({ tag: 'input', role, label, locators: [{ by: 'role' as const, role, name: label }] });
const open = (path = '/new', origin = o) => ev('navigate', { transition: 'direct', path, origin });
const fill = async (label: string, v: string) => ev('fill', { target: target(label), value: await maskValue('k', v) });
const click = (label: string, role = 'button') => ev('click', { target: target(label, role) });

describe('noticing repeats', () => {
  it('finds a task among other browsing, with one step skipped once', async () => {
    const log: RecordedEvent[] = [];
    for (const [n, who] of ['Ana', 'Ben', 'Cy'].entries()) {
      log.push(open('/news', 'https://other.test'), click(`Story ${'abc'[n]}`, 'link'));
      log.push(open(), await fill('Name', who));
      if (n !== 1) log.push(await fill('City', who + 'ville'));
      log.push(await fill('Region', 'North'), click('Save contact'), ev('submit', { method: 'post' }));
    }
    const [f, ...rest] = findTasks(log);
    expect(rest).toEqual([]);
    expect(f.name).toBe('Save contact on crm.test');
    expect(f.runs).toHaveLength(3);
    const plan = makePlan(f.name, f.runs);
    expect(plan.steps.map((s) => s.kind)).toContain('fill');
    expect(plan.steps.filter((s) => s.ask).map((s) => s.title)).toEqual(['Click “Save contact”']);
    expect(plan.fields.map((x) => [x.name, x.changes])).toEqual([['name', true], ['city', true], ['region', false]]);
  });
  it('says nothing after two times, or for clicking around', async () => {
    const twice = [];
    for (const v of ['a', 'b']) twice.push(open(), await fill('Name', v), click('Save contact'));
    expect(findTasks(twice)).toEqual([]);
    const browsing = [1, 2, 3, 4].flatMap(() => [click('Next', 'link'), click('Photo', 'link'), click('Like', 'link')]);
    expect(findTasks(browsing)).toEqual([]);
  });
  it('notices a page opened at the same time each day, but not at random times', () => {
    const at = (d: number, h: number, m: number) => ({ ...open('/', 'https://www.youtube.com'), t: new Date(2026, 5, d, h, m).getTime() });
    const [f] = findTasks([at(1, 10, 2), at(2, 9, 55), at(3, 10, 10)]);
    expect(f.name).toBe('Open youtube.com');
    expect(usualTime(f.runs.map((r) => r.startedAt))).toBe(602);
    expect(makePlan(f.name, f.runs).steps).toMatchObject([{ kind: 'open', url: 'https://www.youtube.com/' }]);
    expect(findTasks([at(1, 8, 0), at(2, 13, 0), at(3, 21, 0)])).toEqual([]);
  });
  it('picks by position when a different item is opened from the same place', async () => {
    const runs = [];
    for (const v of ['one', 'two', 'three']) runs.push(open('/list'), await fill('Search', v), ev('click', { path: '/list', target: { tag: 'a', role: 'link', label: 'link', pos: 0, text: await maskValue('k', v + ' title'), locators: [{ by: 'css', value: 'ul > li:nth-of-type(1) > a' }] } }));
    const [f] = findTasks(runs);
    const plan = makePlan(f.name, f.runs);
    expect(plan.steps.at(-1)!.nth).toEqual({ css: 'ul > li > a', pos: 0 });
    expect(plan.fields.map((x) => x.name)).toEqual(['search']);
  });
  it('compares step lists', () => {
    expect(similarity(['a', 'b'], ['a', 'b'])).toBe(1);
    expect(similarity(['a', 'b'], ['c', 'd'])).toBe(0);
  });
});
