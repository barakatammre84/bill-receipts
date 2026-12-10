// Polite downloader for government sites: identifies itself, times out, retries once.
export interface FetchResult {
  status: number;
  body: string;
}

export type Fetcher = (url: string) => Promise<FetchResult>;

export function makeFetcher(contact = "see GitHub repo barakatammre84/bill-receipts"): Fetcher {
  const headers = {
    "User-Agent": `BillReceipts/0.1 (nonpartisan civic data engine; ${contact})`,
    Accept: "application/xml, application/json, text/xml, */*",
  };
  return async (url: string) => {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(60_000) });
        // 5xx and 429 are worth one retry; everything else is final.
        if ((res.status >= 500 || res.status === 429) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 2000));
          continue;
        }
        return { status: res.status, body: res.status === 200 ? await res.text() : "" };
      } catch (e) {
        lastErr = e;
        if (attempt === 0) await new Promise((r) => setTimeout(r, 2000));
      }
    }
    throw new Error(`Download failed: ${url} (${String(lastErr)})`);
  };
}
