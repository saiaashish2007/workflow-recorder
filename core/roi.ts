export interface RoiInputs {
  minutesPerItem: number;
  itemsPerMonth: number;
  hourlyCost: number;
  /** Time a person still spends approving each item. */
  reviewMinutes: number;
  /** Share of items the automation can handle, 0 to 100. */
  coverage: number;
  buildCost: number;
  monthlyCost: number;
  months: number;
}

/** BLS average private-industry compensation per hour, June 2026, as cited in Soren's ROI guide. */
export const DEFAULT_HOURLY = 46.89;

export function roi(i: RoiInputs) {
  const hoursNow = (i.minutesPerItem * i.itemsPerMonth) / 60;
  const costNow = hoursNow * i.hourlyCost;
  const covered = (i.itemsPerMonth * i.coverage) / 100;
  const hoursSaved = (Math.max(0, i.minutesPerItem - i.reviewMinutes) * covered) / 60;
  const valuePerMonth = hoursSaved * i.hourlyCost;
  const totalCost = i.buildCost + i.monthlyCost * i.months;
  const net = valuePerMonth - i.monthlyCost;
  return {
    hoursNow, costNow, hoursSaved, valuePerMonth, totalCost,
    /** (value − cost) ÷ cost over the period; null until costs are entered. */
    roi: totalCost > 0 ? (valuePerMonth * i.months - totalCost) / totalCost : null,
    paybackMonths: i.buildCost > 0 && net > 0 ? i.buildCost / net : null,
    neverPaysBack: totalCost > 0 && net <= 0,
  };
}
