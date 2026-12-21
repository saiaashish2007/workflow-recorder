import type { Analysis } from './analyze';
import type { Bot } from './codegen';
import { roi, type RoiInputs } from './roi';

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} sec`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} sec` : `${m} min`;
  return `${Math.floor(m / 60)} hr ${m % 60} min`;
}
export const money = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 });

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function toMarkdown(a: Analysis, bot: Bot, inputs: RoiInputs): string {
  const r = roi(inputs);
  const L: string[] = [
    `# ${a.name}`, '',
    `Measured from ${a.runCount} recorded ${a.runCount === 1 ? 'item' : 'items'} across ${a.apps.join(', ')}.`, '',
    '## Baseline', '', '| Measure | Today |', '| --- | --- |',
    `| Hands-on time per item (median) | ${duration(a.medianActiveMs)} |`,
    `| Start to finish per item (median) | ${duration(a.medianElapsedMs)} |`,
    `| Items per month (entered by hand) | ${inputs.itemsPerMonth} |`,
    `| Hours per month | ${r.hoursNow.toFixed(1)} |`,
    `| Cost per month at ${money(inputs.hourlyCost)} an hour | ${money(r.costNow)} |`,
    '', '## Steps', '', '| # | Step | Where | Median time | Done in | Approval |', '| --- | --- | --- | --- | --- | --- |',
    ...a.steps.map((m, i) => `| ${i + 1} | ${cell(m.step.title)} | ${cell(m.step.origin.replace(/^https?:\/\//, ''))} | ${duration(m.medianMs)} | ${m.seen} of ${a.runCount} | ${bot.approvals.includes(i) ? 'Yes' : ''} |`),
  ];
  if (a.transfers.length) L.push('', '## Information entered more than once', '', ...a.transfers.map((t) => `- ${t.from}${t.fromApp ? ` (${t.fromApp})` : ''} to ${t.to} (${t.toApp}), ${t.runs} of ${a.runCount} items, ${t.how === 'both' ? 'pasted or retyped' : t.how}`));
  const runs = (x: number[]) => `item${x.length > 1 ? 's' : ''} ${x.join(', ')}`;
  if (a.extras.length || a.skipped.length) L.push('', '## Where items were done differently', '', ...a.extras.map((v) => `- Extra step in ${runs(v.runs)}: ${v.title}`), ...a.skipped.map((v) => `- Skipped in ${runs(v.runs)}: ${v.title}`));
  L.push('', '## If this is automated', '',
    `Assumes the bot handles ${inputs.coverage}% of items and a person spends ${inputs.reviewMinutes} minutes approving each one.`, '',
    `- Hours saved per month: ${r.hoursSaved.toFixed(1)}`, `- Value per month: ${money(r.valuePerMonth)}`,
    r.roi === null ? '- Return: enter build and running costs to calculate it' : `- Return over ${inputs.months} months: ${(r.roi * 100).toFixed(0)}%`);
  if (r.paybackMonths !== null) L.push(`- Pays back in ${r.paybackMonths.toFixed(1)} months`);
  if (bot.warnings.length) L.push('', '## Check before relying on this', '', ...bot.warnings.map((w) => `- ${w}`));
  return L.join('\n') + '\n';
}
