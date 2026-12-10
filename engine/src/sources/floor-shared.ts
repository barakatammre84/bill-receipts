// Floor schedule types and date helpers, kept free of the XML library so the free-plan Worker stays small.

export interface FloorItem {
  itemId: string;
  category: string; // e.g. "Items that may be considered under suspension of the rules"
  categoryOrder: number;
  itemOrder: number;
  legisNum: string; // as the House writes it, e.g. "H.R. 11270"
  billId: string | null; // our ID, e.g. "119-hr-11270" (null for things that are not a bill)
  title: string;
  docUrl: string | null; // text the House will vote on (PDF)
  addedAt: string | null;
  removedAt: string | null; // set when the item was taken off this week's plan
}

export interface FloorWeek {
  weekDate: string; // Monday, "2026-12-07"
  congress: number;
  updatedAt: string | null;
  sourceUrl: string;
  items: FloorItem[];
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Monday of the week that contains this moment, using Washington, D.C. time. */
export function mondayOf(now: Date): string {
  // Eastern time is UTC-5 (winter) or UTC-4 (summer). Using -5 all year only matters between
  // midnight and 1 a.m. on a Monday in summer, which is fine for a weekly schedule.
  const eastern = new Date(now.getTime() - 5 * 3_600_000);
  const day = eastern.getUTCDay(); // 0 = Sunday
  const back = day === 0 ? 6 : day - 1;
  return ymd(new Date(Date.UTC(eastern.getUTCFullYear(), eastern.getUTCMonth(), eastern.getUTCDate() - back)));
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(isoDate + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return ymd(d);
}

export function floorScheduleUrl(weekDate: string): string {
  const compact = weekDate.replace(/-/g, "");
  return `https://docs.house.gov/billsthisweek/${compact}/${compact}.xml`;
}

