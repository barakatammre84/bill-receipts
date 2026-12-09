// Bill details from the official Congress.gov API (Library of Congress).
// Needs a free api.data.gov key, stored as the Cloudflare secret CONGRESS_API_KEY.
// The key travels in a request header, never in a web address, so it never shows up in logs.
import type { FetchResult } from "../lib/http";
import { billLabel, stripHtml, type BillType } from "../lib/util";

export type KeyedFetcher = (url: string) => Promise<FetchResult>;

export function makeCongressFetcher(apiKey: string, contact = "github.com/barakatammre84/bill-receipts"): KeyedFetcher {
  return async (url: string) => {
    const res = await fetch(url, {
      headers: { "X-Api-Key": apiKey, Accept: "application/json", "User-Agent": `BillReceipts/0.1 (nonpartisan civic app; ${contact})` },
      signal: AbortSignal.timeout(30_000),
    });
    return { status: res.status, body: res.status === 200 ? await res.text() : "" };
  };
}

export interface BillBasics {
  billId: string;
  congress: number;
  type: BillType;
  number: number;
  label: string;
  title: string;
  introducedDate: string | null;
  originChamber: string | null;
  sponsorBioguide: string | null;
  sponsorName: string | null;
  policyArea: string | null;
  latestActionDate: string | null;
  latestActionText: string | null;
  crsSummary: string | null;
  crsSummaryVersion: string | null;
  congressGovUrl: string;
  sourceUrl: string; // the public API address (no key)
}

export function billApiUrl(billId: string): string {
  const [congress, type, number] = billId.split("-");
  return `https://api.congress.gov/v3/bill/${congress}/${type}/${number}?format=json`;
}

/** Returns null when Congress.gov does not have the bill yet (brand-new bills can take a day or two). */
export async function fetchBillBasics(billId: string, get: KeyedFetcher): Promise<BillBasics | null> {
  const url = billApiUrl(billId);
  const res = await get(url);
  if (res.status === 404) return null;
  if (res.status !== 200) throw new Error(`Congress.gov answered ${res.status} for ${billId}`);
  const b = JSON.parse(res.body)?.bill;
  if (!b) return null;
  const [congress, type, number] = billId.split("-");
  let crsSummary: string | null = null;
  let crsSummaryVersion: string | null = null;
  if (b.summaries?.count) {
    const s = await get(url.replace("?format=json", "/summaries?format=json"));
    if (s.status === 200) {
      const list = (JSON.parse(s.body)?.summaries ?? []) as { text?: string; actionDesc?: string; updateDate?: string; actionDate?: string }[];
      const latest = [...list].sort((a, c) => String(a.updateDate ?? a.actionDate).localeCompare(String(c.updateDate ?? c.actionDate))).at(-1);
      if (latest?.text) {
        crsSummary = stripHtml(latest.text);
        crsSummaryVersion = latest.actionDesc ?? null;
      }
    }
  }
  const sponsor = b.sponsors?.[0];
  return {
    billId,
    congress: Number(congress),
    type: type as BillType,
    number: Number(number),
    label: billLabel(type as BillType, number),
    title: b.title ?? "",
    introducedDate: b.introducedDate ?? null,
    originChamber: b.originChamber ?? null,
    sponsorBioguide: sponsor?.bioguideId ?? null,
    sponsorName: sponsor?.fullName ?? null,
    policyArea: b.policyArea?.name ?? null,
    latestActionDate: b.latestAction?.actionDate ?? null,
    latestActionText: b.latestAction?.text ?? null,
    crsSummary,
    crsSummaryVersion,
    congressGovUrl: b.legislationUrl ?? `https://www.congress.gov/bill/${congress}th-congress/`,
    sourceUrl: url,
  };
}
