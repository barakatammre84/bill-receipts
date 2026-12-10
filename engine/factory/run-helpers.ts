// Small helpers for the fact engine job, kept apart from run.ts so tests can import them.

/**
 * Congress.gov puts its pages behind a bot check, so for its bill files we use the same document on
 * GovInfo (the Government Publishing Office), which serves it openly.
 */
export function openTextUrl(url: string): string {
  const m = /congress\.gov\/\d+\/bills\/[a-z]+\d+\/(BILLS-[0-9a-z]+)\.(?:pdf|htm|xml)/i.exec(url);
  return m ? `https://www.govinfo.gov/content/pkg/${m[1]}/html/${m[1]}.htm` : url;
}
