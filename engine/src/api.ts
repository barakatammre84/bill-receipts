// Read-only JSON API. The future app (web + mobile) will read from these.
import type { DB } from "./db/store";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "public, max-age=120",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), { status, headers: JSON_HEADERS });
}

function limitParam(url: URL, dflt = 25, max = 100): number {
  const n = Number(url.searchParams.get("limit") ?? dflt);
  return Number.isFinite(n) ? Math.min(Math.max(1, Math.floor(n)), max) : dflt;
}

const parseJsonCols = (row: Record<string, unknown>, cols: string[]) => {
  for (const c of cols) {
    if (typeof row[c] === "string") {
      try {
        row[c.replace(/_json$/, "")] = JSON.parse(row[c] as string);
      } catch {
        row[c.replace(/_json$/, "")] = null;
      }
      if (c.endsWith("_json")) delete row[c];
    }
  }
  return row;
};

export const DISCLAIMER =
  "Bill Receipts is an independent, nonpartisan project. It is not affiliated with or endorsed by the U.S. Congress or any government agency. All data comes from official public sources: govinfo.gov, congress.gov, clerk.house.gov and senate.gov.";

export async function handleApi(req: Request, db: DB): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const parts = path.split("/").filter(Boolean); // e.g. ["api","bills","119-hr-3838"]

  if (path === "/") {
    return json({
      name: "Bill Receipts data engine",
      disclaimer: DISCLAIMER,
      endpoints: [
        "/api/health",
        "/api/bills?limit=25&flag=no_recorded_vote&status=became_law",
        "/api/bills/{bill_id}  (example: /api/bills/119-hr-3838)",
        "/api/flags  (counts of each flag)",
        "/api/votes?chamber=house&limit=25",
        "/api/votes/{vote_id}  (example: /api/votes/house-2025-262)",
        "/api/members/{bioguide_id}/votes",
      ],
    });
  }

  if (path === "/api/health") {
    const { results: lastRuns } = await db
      .prepare(
        `SELECT job, started_at, finished_at, ok, items, message FROM sync_log
         WHERE id IN (SELECT MAX(id) FROM sync_log GROUP BY job) ORDER BY job`,
      )
      .all();
    const count = async (t: string) => Number((await db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>())?.n ?? 0);
    return json({
      counts: {
        legislators: await count("legislators"),
        bills: await count("bills"),
        flags: await count("bill_flags"),
        roll_calls: await count("roll_calls"),
        member_votes: await count("member_votes"),
        bills_waiting: await count("bill_queue"),
      },
      last_runs: lastRuns,
    });
  }

  if (path === "/api/flags") {
    const { results } = await db
      .prepare("SELECT flag, MIN(label) AS example_label, COUNT(*) AS bills FROM bill_flags GROUP BY flag ORDER BY bills DESC")
      .all();
    return json({ flags: results });
  }

  if (parts[0] === "api" && parts[1] === "bills" && parts.length === 2) {
    const flag = url.searchParams.get("flag");
    const status = url.searchParams.get("status");
    const where: string[] = [];
    const binds: unknown[] = [];
    if (flag) {
      where.push("b.bill_id IN (SELECT bill_id FROM bill_flags WHERE flag = ?)");
      binds.push(flag);
    }
    if (status) {
      where.push("b.status = ?");
      binds.push(status);
    }
    const sql = `SELECT b.bill_id, b.label, b.title, b.status, b.latest_action_date, b.latest_action_text, b.sponsor_name,
                   b.policy_area, (SELECT json_group_array(json_object('flag', f.flag, 'label', f.label))
                                   FROM bill_flags f WHERE f.bill_id = b.bill_id) AS flags_json
                 FROM bills b ${where.length ? "WHERE " + where.join(" AND ") : ""}
                 ORDER BY b.latest_action_date DESC, b.bill_id LIMIT ?`;
    const { results } = await db.prepare(sql).bind(...binds, limitParam(url)).all<Record<string, unknown>>();
    return json({ bills: results.map((r) => parseJsonCols(r, ["flags_json"])) });
  }

  if (parts[0] === "api" && parts[1] === "bills" && parts.length === 3) {
    const bill = await db.prepare("SELECT * FROM bills WHERE bill_id = ?").bind(parts[2]).first<Record<string, unknown>>();
    if (!bill) return json({ error: "Bill not found (it may not be synced yet)" }, 404);
    const { results: flags } = await db
      .prepare("SELECT flag, label, explanation, evidence, evidence_date FROM bill_flags WHERE bill_id = ?")
      .bind(parts[2])
      .all();
    const { results: votes } = await db
      .prepare("SELECT vote_id, chamber, vote_date, question, result, yea, nay, present, not_voting, source_url FROM roll_calls WHERE bill_id = ? ORDER BY vote_date")
      .bind(parts[2])
      .all();
    parseJsonCols(bill, ["folded_in_titles", "actions_json", "cbo_json", "text_versions_json", "related_json"]);
    return json({ bill, receipts: flags, roll_calls: votes, disclaimer: DISCLAIMER });
  }

  if (parts[0] === "api" && parts[1] === "votes" && parts.length === 2) {
    const chamber = url.searchParams.get("chamber");
    const { results } = await db
      .prepare(
        `SELECT vote_id, chamber, vote_date, question, result, description, bill_id, yea, nay, present, not_voting, source_url
         FROM roll_calls ${chamber ? "WHERE chamber = ?" : ""} ORDER BY vote_date DESC LIMIT ?`,
      )
      .bind(...(chamber ? [chamber] : []), limitParam(url))
      .all();
    return json({ votes: results });
  }

  if (parts[0] === "api" && parts[1] === "votes" && parts.length === 3) {
    const vote = await db.prepare("SELECT * FROM roll_calls WHERE vote_id = ?").bind(parts[2]).first();
    if (!vote) return json({ error: "Vote not found" }, 404);
    const { results: members } = await db
      .prepare("SELECT member_id, name, party, state, position FROM member_votes WHERE vote_id = ? ORDER BY state, name")
      .bind(parts[2])
      .all();
    return json({ vote, members });
  }

  if (parts[0] === "api" && parts[1] === "members" && parts[3] === "votes" && parts.length === 4) {
    const member = await db.prepare("SELECT * FROM legislators WHERE bioguide_id = ?").bind(parts[2]).first();
    const { results } = await db
      .prepare(
        `SELECT r.vote_id, r.chamber, r.vote_date, r.question, r.result, r.bill_id, m.position
         FROM member_votes m JOIN roll_calls r ON r.vote_id = m.vote_id
         WHERE m.member_id = ? ORDER BY r.vote_date DESC LIMIT ?`,
      )
      .bind(parts[2], limitParam(url, 50, 500))
      .all();
    return json({ member, votes: results });
  }

  return json({ error: "Not found" }, 404);
}
