// The House's weekly floor schedule: the bills the Majority Leader expects to bring up this week.
// Published by the House at https://docs.house.gov/floor/ as one XML file per week:
//   https://docs.house.gov/billsthisweek/{YYYYMMDD}/{YYYYMMDD}.xml   (the date is that week's Monday)
// The file is updated many times a week. Items dropped from the plan keep a "remove-date".
import { parseXml } from "../lib/xml";
import { arr, normalizeBillRef, text, type BillType } from "../lib/util";
import { billStatusUrl } from "./billstatus";

export { addDays, floorScheduleUrl, mondayOf, type FloorItem, type FloorWeek } from "./floor-shared";
import type { FloorItem, FloorWeek } from "./floor-shared";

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
