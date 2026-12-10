// One schedule, every 5 minutes, takes turns between the jobs. The free plan allows only 5 schedules
// per Cloudflare account, shared with Ammre's other projects, so this uses just one.
// Must match "triggers.crons" in the main wrangler.jsonc.
export const CRON = "*/5 * * * *";

/** Which job runs at a given time (UTC). House every 10 min, Senate every 20, bills every 30, schedule hourly, members daily. */
export function jobForTime(t: Date): string {
  const m = t.getUTCMinutes() - (t.getUTCMinutes() % 5);
  if (m % 10 === 0) return "house_votes"; // :00 :10 :20 :30 :40 :50
  if (m === 5 || m === 25 || m === 45) return "senate_votes";
  if (m === 35) return "floor_schedule";
  if (m === 55 && t.getUTCHours() === 9) return "legislators";
  return "bill_details"; // :15 and :55
}
