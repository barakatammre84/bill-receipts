// Read-only JSON API. The future app (web + mobile) will read from these.
import type { DB } from "./db/store";
import { mondayOf } from "./sources/floor-shared";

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
        "/api/week  (this week's House floor schedule, with bill details and votes)",
        "/api/lawmakers?state=NY&district=16  (your House member and senators, and how they voted recently)",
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
        // Counted from the vote totals so this page stays cheap (no scan of every member's vote).
        member_votes: Number(
          (await db
            .prepare("SELECT SUM(COALESCE(yea,0)+COALESCE(nay,0)+COALESCE(present,0)+COALESCE(not_voting,0)) AS n FROM roll_calls")
            .first<{ n: number }>())?.n ?? 0,
        ),
        floor_items: await count("floor_items"),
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
    const vote = await db.prepare("SELECT * FROM roll_calls WHERE vote_id = ?").bind(parts[2]).first<Record<string, any>>();
    if (!vote) return json({ error: "Vote not found" }, 404);
    let { results: members } = await db
      .prepare("SELECT member_id, name, party, state, position FROM member_votes WHERE vote_id = ? ORDER BY state, name")
      .bind(parts[2])
      .all<Record<string, unknown>>();
    // Free plan: members are packed inside the roll call row.
    if (!members.length && vote.members_json) {
      const pos = JSON.parse(vote.positions_json ?? "{}") as Record<string, string>;
      members = (JSON.parse(vote.members_json) as string[][])
        .map(([member_id, name, party, state]) => ({ member_id, name, party, state, position: pos[member_id] }))
        .sort((a, b) => `${a.state}${a.name}`.localeCompare(`${b.state}${b.name}`));
    }
    delete vote.positions_json;
    delete vote.members_json;
    return json({ vote, members });
  }

  if (parts[0] === "api" && parts[1] === "members" && parts[3] === "votes" && parts.length === 4) {
    const member = await db.prepare("SELECT * FROM legislators WHERE bioguide_id = ?").bind(parts[2]).first();
    const { results } = await db
      .prepare(
        `SELECT vote_id, chamber, vote_date, question, result, bill_id, position FROM (
           SELECT r.vote_id, r.chamber, r.vote_date, r.question, r.result, r.bill_id, m.position
           FROM member_votes m JOIN roll_calls r ON r.vote_id = m.vote_id WHERE m.member_id = ?
           UNION ALL
           SELECT vote_id, chamber, vote_date, question, result, bill_id, json_extract(positions_json, '$.' || ?)
           FROM roll_calls WHERE positions_json IS NOT NULL AND json_extract(positions_json, '$.' || ?) IS NOT NULL)
         ORDER BY vote_date DESC LIMIT ?`,
      )
      .bind(parts[2], parts[2], parts[2], limitParam(url, 50, 500))
      .all();
    return json({ member, votes: results });
  }

  if (path === "/api/week") return json(await weekFeed(db, url));
  if (path === "/api/lawmakers") return lawmakers(db, url);

  return json({ error: "Not found" }, 404);
}

// Plain-English names for the House's schedule headings.
export function plainCategory(category: string): { label: string; explanation: string } {
  const c = category.toLowerCase();
  if (c.includes("suspension"))
    return { label: "Fast-track vote", explanation: "40 minutes of debate, no changes allowed, and it needs two-thirds of the House to pass." };
  if (c.includes("pursuant to a rule"))
    return { label: "Full debate", explanation: "The House first sets the rules for debate and which changes may be offered, then votes. A simple majority passes it." };
  return { label: "May come up", explanation: "Listed by House leaders as possible business this week." };
}

const SUMMARY_CHARS = 600;
const shorten = (s: unknown, n = SUMMARY_CHARS) => {
  if (typeof s !== "string" || !s) return null;
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  return cut.slice(0, Math.max(cut.lastIndexOf(". ") + 1, cut.lastIndexOf(" "))).trim() + " ...";
};

/** This week's House floor schedule, joined with bill details and any recorded votes so far. */
export async function weekFeed(db: DB, url: URL, now = new Date()) {
  const asked = url.searchParams.get("week");
  let week = asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : null;
  if (!week) {
    // This week if the House posted one; otherwise the most recent week we have.
    const row = await db
      .prepare("SELECT MAX(week_date) AS w FROM floor_items WHERE week_date <= ?")
      .bind(mondayOf(now))
      .first<{ w: string | null }>();
    week = row?.w ?? mondayOf(now);
  }
  const { results: items } = await db
    .prepare(
      `SELECT f.legis_num, f.bill_id, f.title AS schedule_title, f.category, f.doc_url, f.added_at, f.source_url,
              b.title AS official_title, b.status, b.latest_action_date, b.latest_action_text, b.crs_summary, b.congress_gov_url,
              b.sponsor_name, b.policy_area, b.crs_summary_version,
              (SELECT json_group_array(json_object('flag', fl.flag, 'label', fl.label, 'explanation', fl.explanation))
                 FROM bill_flags fl WHERE fl.bill_id = f.bill_id) AS flags_json
       FROM floor_items f LEFT JOIN bills b ON b.bill_id = f.bill_id
       WHERE f.week_date = ? AND f.removed_at IS NULL
       ORDER BY f.category_order, f.item_order`,
    )
    .bind(week)
    .all<Record<string, any>>();
  const { results: votes } = await db
    .prepare(
      `SELECT vote_id, chamber, vote_date, question, result, description, bill_id, yea, nay, present, not_voting, source_url
       FROM roll_calls WHERE vote_date >= ? AND vote_date < date(?, '+7 days') ORDER BY vote_date DESC`,
    )
    .bind(week, week)
    .all<Record<string, any>>();

  const byBill = new Map<string, Record<string, any>[]>();
  for (const v of votes) if (v.bill_id) byBill.set(v.bill_id, [...(byBill.get(v.bill_id) ?? []), v]);
  const scheduled = new Set(items.map((i) => i.bill_id).filter(Boolean));

  const bills = items.map((i) => {
    const billVotes = (i.bill_id && byBill.get(i.bill_id)) || [];
    parseJsonCols(i, ["flags_json"]);
    return {
      label: i.legis_num,
      bill_id: i.bill_id,
      title: i.official_title || i.schedule_title,
      schedule_title: i.schedule_title,
      how: plainCategory(i.category),
      status: i.status ?? null,
      latest_action: i.latest_action_text ? { date: i.latest_action_date, text: i.latest_action_text } : null,
      summary: shorten(i.crs_summary),
      summary_source: i.crs_summary ? "Congressional Research Service (nonpartisan)" : null,
      summary_version: i.crs_summary_version ?? null,
      sponsor: i.sponsor_name ?? null,
      topic: i.policy_area ?? null,
      flags: (i.flags ?? []).filter((f: any) => f && f.flag),
      votes: billVotes,
      links: { text: i.doc_url, congress_gov: i.congress_gov_url ?? null, schedule: i.source_url },
      details_ready: Boolean(i.official_title),
    };
  });
  // Bills that already had a vote this week come first, newest vote first; the rest keep the House's order.
  const lastVote = (b: { votes: Record<string, any>[] }) => b.votes[0]?.vote_date ?? "";
  bills.sort((a, b) => (lastVote(b) > lastVote(a) ? 1 : lastVote(b) < lastVote(a) ? -1 : 0));

  return {
    week,
    house_schedule_url: `https://docs.house.gov/floor/Default.aspx?date=${week}`,
    bills,
    other_votes: votes.filter((v) => !v.bill_id || !scheduled.has(v.bill_id)),
    disclaimer: DISCLAIMER,
  };
}

/** A person's own lawmakers (by state and House district) and how each voted on recent roll calls. */
async function lawmakers(db: DB, url: URL): Promise<Response> {
  const state = (url.searchParams.get("state") ?? "").toUpperCase();
  const district = Number(url.searchParams.get("district"));
  if (!/^[A-Z]{2}$/.test(state) || !Number.isInteger(district) || district < 0 || district > 60)
    return json({ error: "Give state=XX and district=N (0 for at-large)" }, 400);
  const sinceParam = url.searchParams.get("since");
  const since = sinceParam && /^\d{4}-\d{2}-\d{2}$/.test(sinceParam) ? sinceParam : new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);

  const { results: members } = await db
    .prepare(
      `SELECT bioguide_id, full_name, party, chamber, state, district, website FROM legislators
       WHERE in_office = 1 AND state = ? AND (chamber = 'senate' OR (chamber = 'house' AND district = ?))
       ORDER BY chamber, last_name`,
    )
    .bind(state, district)
    .all<Record<string, any>>();
  const ids = members.map((m) => m.bioguide_id);
  if (!ids.length) return json({ members: [], votes: [], since });

  // One column per lawmaker: their vote, from the packed free-plan field or the per-member table.
  const cols = ids
    .map(
      (_, i) => `COALESCE(json_extract(r.positions_json, '$.' || ?${i + 1}),
                 (SELECT position FROM member_votes mv WHERE mv.vote_id = r.vote_id AND mv.member_id = ?${i + 1})) AS p${i}`,
    )
    .join(", ");
  const n = ids.length;
  const { results: rows } = await db
    .prepare(
      `SELECT r.vote_id, r.chamber, r.vote_date, r.question, r.result, r.description, r.bill_id, r.yea, r.nay, r.source_url,
              b.label AS bill_label, b.title AS bill_title, ${cols}
       FROM roll_calls r LEFT JOIN bills b ON b.bill_id = r.bill_id
       WHERE r.vote_date >= ?${n + 1} ORDER BY r.vote_date DESC LIMIT 300`,
    )
    .bind(...ids, since)
    .all<Record<string, any>>();

  const votes: Record<string, any>[] = [];
  for (const r of rows) {
    const positions: Record<string, string> = {};
    ids.forEach((id, i) => {
      if (r[`p${i}`]) positions[id] = r[`p${i}`];
      delete r[`p${i}`];
    });
    if (Object.keys(positions).length) votes.push({ ...r, positions });
  }
  return json({ members, since, votes, disclaimer: DISCLAIMER });
}
