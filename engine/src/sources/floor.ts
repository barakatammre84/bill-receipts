// The House's weekly floor schedule: the bills the Majority Leader expects to bring up this week.
// Published by the House at https://docs.house.gov/floor/ as one XML file per week:
//   https://docs.house.gov/billsthisweek/{YYYYMMDD}/{YYYYMMDD}.xml   (the date is that week's Monday)
// The file is updated many times a week. Items dropped from the plan keep a "remove-date".
import { parseXml } from "../lib/xml";
import { arr, normalizeBillRef, text, type BillType } from "../lib/util";
import { billStatusUrl } from "./billstatus";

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

/** Returns null if the file is not a floor schedule (for example, a week with nothing published). */
export function parseFloorSchedule(xml: string, sourceUrl: string): FloorWeek | null {
  const root = parseXml(xml)?.floorschedule;
  if (!root || typeof root !== "object") return null;
  const congress = Number(root["@_congress-num"]) || 0;
  const weekDate = String(root["@_week-date"] ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekDate)) return null;
  const items: FloorItem[] = [];
  for (const cat of arr(root.category)) {
    const category = String(cat["@_type"] ?? "").trim();
    const categoryOrder = Number(cat["@_sort-order"]) || 0;
    for (const it of arr(cat["floor-items"]?.["floor-item"])) {
      const legisNum = text(it["legis-num"]).replace(/\s+/g, " ");
      const file = arr(it.files?.file)[0];
      const removed = String(it["@_remove-date"] ?? "").trim();
      items.push({
        itemId: String(it["@_id"] ?? ""),
        category,
        categoryOrder,
        itemOrder: Number(it["@_sort-order"]) || 0,
        legisNum,
        billId: normalizeBillRef(legisNum, congress),
        title: text(it["floor-text"]).replace(/\s+/g, " "),
        docUrl: file?.["@_doc-url"] ? String(file["@_doc-url"]).replace(/^http:\/\//, "https://") : null,
        addedAt: it["@_add-date"] ? String(it["@_add-date"]) : null,
        removedAt: removed || null,
      });
    }
  }
  return {
    weekDate,
    congress,
    updatedAt: root["@_update-date"] ? String(root["@_update-date"]) : null,
    sourceUrl,
    items: items.filter((i) => i.itemId),
  };
}

/** Official GovInfo bill-status file for a bill ID like "119-hr-11270". */
export function billStatusUrlForId(billId: string): string {
  const [congress, type, number] = billId.split("-");
  return billStatusUrl(Number(congress), type as BillType, Number(number));
}
