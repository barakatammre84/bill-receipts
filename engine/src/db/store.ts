// Everything that reads or writes the database lives here.
// Works with Cloudflare D1 in production and with a local SQLite adapter in tests.
import type { ParsedBill } from "../sources/billstatus";
import type { Flag } from "../analysis/flags";
import type { RollCall } from "../sources/votes";
import type { Legislator } from "../sources/legislators";
import type { FloorWeek } from "../sources/floor";
import { nowIso } from "../lib/util";

/** The small part of the D1 API we use. */
export interface Stmt {
  bind(...values: unknown[]): Stmt;
  run(): Promise<unknown>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}
export interface DB {
  prepare(sql: string): Stmt;
  batch(stmts: Stmt[]): Promise<unknown[]>;
}

// ---------- bookmarks ----------
export async function getState(db: DB, key: string): Promise<string | null> {
  const row = await db.prepare("SELECT value FROM sync_state WHERE key = ?").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}
export async function setState(db: DB, key: string, value: string): Promise<void> {
  await db
    .prepare(
      "INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(key, value, nowIso())
    .run();
}

// ---------- run log ----------
export async function logStart(db: DB, job: string): Promise<number> {
  const row = await db
    .prepare("INSERT INTO sync_log (job, started_at) VALUES (?, ?) RETURNING id")
    .bind(job, nowIso())
    .first<{ id: number }>();
  return row?.id ?? 0;
}
export async function logFinish(db: DB, id: number, ok: boolean, items: number, message: string): Promise<void> {
  await db
    .prepare("UPDATE sync_log SET finished_at = ?, ok = ?, items = ?, message = ? WHERE id = ?")
    .bind(nowIso(), ok ? 1 : 0, items, message.slice(0, 2000), id)
    .run();
}

// ---------- legislators ----------
export async function upsertLegislators(db: DB, people: Legislator[]): Promise<void> {
  const now = nowIso();
  const stmts = people.map((p) =>
    db
      .prepare(
        `INSERT INTO legislators (bioguide_id, lis_id, first_name, last_name, full_name, chamber, party, state, district, website,
           in_office, term_end, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(bioguide_id) DO UPDATE SET lis_id=excluded.lis_id, first_name=excluded.first_name, last_name=excluded.last_name,
           full_name=excluded.full_name, chamber=excluded.chamber, party=excluded.party, state=excluded.state,
           district=excluded.district, website=excluded.website, in_office=excluded.in_office, term_end=excluded.term_end,
           updated_at=excluded.updated_at`,
      )
      .bind(p.bioguideId, p.lisId, p.firstName, p.lastName, p.fullName, p.chamber, p.party, p.state, p.district, p.website,
        p.inOffice ? 1 : 0, p.termEnd, now),
  );
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
}

/** Votes saved before a senator was in our member list are stored as "lis:S123". Fix them up. */
export async function relinkSenateVotes(db: DB): Promise<void> {
  await db
    .prepare(
      `UPDATE member_votes SET member_id = (SELECT bioguide_id FROM legislators WHERE lis_id = substr(member_votes.member_id, 5))
       WHERE member_id LIKE 'lis:%' AND EXISTS (SELECT 1 FROM legislators WHERE lis_id = substr(member_votes.member_id, 5))`,
    )
    .run();
}

export async function lisToBioguide(db: DB): Promise<Map<string, string>> {
  const { results } = await db
    .prepare("SELECT lis_id, bioguide_id FROM legislators WHERE lis_id IS NOT NULL")
    .all<{ lis_id: string; bioguide_id: string }>();
  return new Map(results.map((r) => [r.lis_id, r.bioguide_id]));
}

export async function countRows(db: DB, table: string): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

// ---------- roll calls ----------
export async function saveRollCall(db: DB, rc: RollCall): Promise<void> {
  const now = nowIso();
  // Members go in as one JSON blob so a 435-member vote is a single statement.
  const members = JSON.stringify(rc.members.map((m) => [m.memberId, m.position, m.name, m.party, m.state]));
  await db.batch([
    db
      .prepare(
        `INSERT INTO roll_calls (vote_id, chamber, congress, session, roll_number, vote_date, question, vote_type, result, description,
           bill_id, yea, nay, present, not_voting, source_url, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(vote_id) DO UPDATE SET vote_date=excluded.vote_date, question=excluded.question, vote_type=excluded.vote_type,
           result=excluded.result, description=excluded.description, bill_id=excluded.bill_id, yea=excluded.yea, nay=excluded.nay,
           present=excluded.present, not_voting=excluded.not_voting, synced_at=excluded.synced_at`,
      )
      .bind(rc.voteId, rc.chamber, rc.congress, rc.session, rc.rollNumber, rc.voteDate, rc.question, rc.voteType, rc.result,
        rc.description, rc.billId, rc.yea, rc.nay, rc.present, rc.notVoting, rc.sourceUrl, now),
    db.prepare("DELETE FROM member_votes WHERE vote_id = ?").bind(rc.voteId),
    db
      .prepare(
        `INSERT INTO member_votes (vote_id, member_id, position, name, party, state)
         SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
                json_extract(value, '$[3]'), json_extract(value, '$[4]')
         FROM json_each(?)`,
      )
      .bind(rc.voteId, members),
  ]);
}

// ---------- bill queue ----------
export async function queueBillFiles(db: DB, files: { url: string; modified: string }[]): Promise<void> {
  const now = nowIso();
  for (let i = 0; i < files.length; i += 500) {
    const chunk = JSON.stringify(files.slice(i, i + 500).map((f) => [f.url, f.modified]));
    await db
      .prepare(
        `INSERT INTO bill_queue (source_xml_url, file_modified, queued_at)
         SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), ? FROM json_each(?)
         WHERE true
         ON CONFLICT(source_xml_url) DO UPDATE SET file_modified = excluded.file_modified,
           attempts = CASE WHEN bill_queue.file_modified = excluded.file_modified THEN bill_queue.attempts ELSE 0 END`,
      )
      .bind(now, chunk)
      .run();
  }
}

export async function nextQueuedBills(db: DB, limit: number) {
  const { results } = await db
    .prepare(
      `SELECT q.source_xml_url AS url, q.file_modified AS modified, b.file_modified AS have
       FROM bill_queue q LEFT JOIN bills b ON b.source_xml_url = q.source_xml_url
       WHERE q.attempts < 3
       ORDER BY q.priority DESC, q.file_modified DESC LIMIT ?`,
    )
    .bind(limit)
    .all<{ url: string; modified: string; have: string | null }>();
  return results;
}

export async function markBillFailed(db: DB, url: string): Promise<void> {
  await db.prepare("UPDATE bill_queue SET attempts = attempts + 1 WHERE source_xml_url = ?").bind(url).run();
}

export async function dequeueBill(db: DB, url: string): Promise<void> {
  await db.prepare("DELETE FROM bill_queue WHERE source_xml_url = ?").bind(url).run();
}

// ---------- bills ----------
export async function saveBill(db: DB, b: ParsedBill, flags: Flag[], fileModified: string): Promise<void> {
  const now = nowIso();
  const stmts: Stmt[] = [
    db
      .prepare(
        `INSERT INTO bills (bill_id, congress, bill_type, number, label, title, introduced_title, introduced_date, origin_chamber,
           sponsor_bioguide, sponsor_name, cosponsor_count, policy_area, latest_action_date, latest_action_text, status,
           crs_summary, crs_summary_version, folded_in_titles, actions_json, cbo_json, text_versions_json, related_json,
           congress_gov_url, source_xml_url, source_updated_at, file_modified, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(bill_id) DO UPDATE SET title=excluded.title, introduced_title=excluded.introduced_title,
           introduced_date=excluded.introduced_date, origin_chamber=excluded.origin_chamber, sponsor_bioguide=excluded.sponsor_bioguide,
           sponsor_name=excluded.sponsor_name, cosponsor_count=excluded.cosponsor_count, policy_area=excluded.policy_area,
           latest_action_date=excluded.latest_action_date, latest_action_text=excluded.latest_action_text, status=excluded.status,
           crs_summary=excluded.crs_summary, crs_summary_version=excluded.crs_summary_version, folded_in_titles=excluded.folded_in_titles,
           actions_json=excluded.actions_json, cbo_json=excluded.cbo_json, text_versions_json=excluded.text_versions_json,
           related_json=excluded.related_json, congress_gov_url=excluded.congress_gov_url, source_xml_url=excluded.source_xml_url,
           source_updated_at=excluded.source_updated_at, file_modified=excluded.file_modified, synced_at=excluded.synced_at`,
      )
      .bind(
        b.billId, b.congress, b.type, b.number, b.label, b.title, b.introducedTitle, b.introducedDate, b.originChamber,
        b.sponsorBioguide, b.sponsorName, b.cosponsorCount, b.policyArea, b.latestActionDate, b.latestActionText, b.status,
        b.crsSummary, b.crsSummaryVersion, JSON.stringify(b.foldedInTitles), JSON.stringify(b.actions), JSON.stringify(b.cbo),
        JSON.stringify(b.textVersions), JSON.stringify(b.related), b.congressGovUrl, b.sourceXmlUrl, b.sourceUpdatedAt,
        fileModified, now,
      ),
    db.prepare("DELETE FROM bill_flags WHERE bill_id = ?").bind(b.billId),
    ...flags.map((f) =>
      db
        .prepare("INSERT INTO bill_flags (bill_id, flag, label, explanation, evidence, evidence_date) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(b.billId, f.flag, f.label, f.explanation, f.evidence, f.evidenceDate),
    ),
    db.prepare("DELETE FROM bill_queue WHERE source_xml_url = ?").bind(b.sourceXmlUrl),
  ];
  await db.batch(stmts);
}

// ---------- House floor schedule ----------
/** Replaces everything saved for that week with the latest version of the schedule. */
export async function saveFloorWeek(db: DB, week: FloorWeek): Promise<void> {
  const now = nowIso();
  const rows = JSON.stringify(
    week.items.map((i) => [i.itemId, i.category, i.categoryOrder, i.itemOrder, i.legisNum, i.billId, i.title, i.docUrl, i.addedAt, i.removedAt]),
  );
  await db.batch([
    db.prepare("DELETE FROM floor_items WHERE week_date = ?").bind(week.weekDate),
    db
      .prepare(
        `INSERT OR REPLACE INTO floor_items (item_id, week_date, category, category_order, item_order, legis_num, bill_id, title,
           doc_url, added_at, removed_at, source_url, synced_at)
         SELECT json_extract(value, '$[0]'), ?, json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'),
                json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[7]'),
                json_extract(value, '$[8]'), json_extract(value, '$[9]'), ?, ?
         FROM json_each(?)`,
      )
      .bind(week.weekDate, week.sourceUrl, now, rows),
  ]);
}

/** Bill IDs on the schedule that we have not saved yet, or saved more than `maxAgeHours` ago. */
export async function staleScheduledBills(db: DB, weekDate: string, maxAgeHours: number): Promise<string[]> {
  const cutoff = new Date(Date.now() - maxAgeHours * 3_600_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT DISTINCT f.bill_id FROM floor_items f LEFT JOIN bills b ON b.bill_id = f.bill_id
       WHERE f.week_date = ? AND f.bill_id IS NOT NULL AND f.removed_at IS NULL AND (b.bill_id IS NULL OR b.synced_at < ?)`,
    )
    .bind(weekDate, cutoff)
    .all<{ bill_id: string }>();
  return results.map((r) => r.bill_id);
}

/** Put files at the front of the download line. */
export async function queuePriorityBills(db: DB, urls: string[]): Promise<void> {
  if (!urls.length) return;
  // A fresh "modified" marker each time means a file that failed earlier (for example, a bill
  // too new to be published yet) gets tried again on the next schedule check.
  const marker = "schedule:" + nowIso();
  await db
    .prepare(
      `INSERT INTO bill_queue (source_xml_url, file_modified, queued_at, priority)
       SELECT value, ?, ?, 1 FROM json_each(?) WHERE true
       ON CONFLICT(source_xml_url) DO UPDATE SET priority = 1, file_modified = excluded.file_modified, attempts = 0`,
    )
    .bind(marker, nowIso(), JSON.stringify(urls))
    .run();
}
