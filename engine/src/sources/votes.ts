// Parsers for official roll-call vote files.
// House: https://clerk.house.gov/evs/{year}/roll{NNN}.xml
// Senate: https://www.senate.gov/legislative/LIS/roll_call_votes/vote{C}{S}/vote_{C}_{S}_{NNNNN}.xml
import { parseXml } from "../lib/xml";
import { arr, houseDate, normalizeBillRef, senateDate, text, toInt } from "../lib/util";

export interface MemberVote {
  memberId: string; // bioguide for House; LIS id for Senate (mapped to bioguide later)
  position: string;
  name: string;
  party: string;
  state: string;
}

export interface RollCall {
  voteId: string;
  chamber: "house" | "senate";
  congress: number;
  session: number;
  rollNumber: number;
  voteDate: string | null;
  question: string;
  voteType: string;
  result: string;
  description: string;
  billId: string | null;
  yea: number | null;
  nay: number | null;
  present: number | null;
  notVoting: number | null;
  sourceUrl: string;
  members: MemberVote[];
}

export function houseRollUrl(year: number, roll: number): string {
  return `https://clerk.house.gov/evs/${year}/roll${String(roll).padStart(3, "0")}.xml`;
}

export function senateVoteUrl(congress: number, session: number, n: number): string {
  return `https://www.senate.gov/legislative/LIS/roll_call_votes/vote${congress}${session}/vote_${congress}_${session}_${String(n).padStart(5, "0")}.xml`;
}

export function senateMenuUrl(congress: number, session: number): string {
  return `https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_${congress}_${session}.xml`;
}

/** Returns null if the file is not a real roll call (the Clerk answers missing rolls with an error page). */
export function parseHouseRoll(xml: string, year: number, sourceUrl: string): RollCall | null {
  const doc = parseXml(xml);
  const root = doc?.["rollcall-vote"];
  if (!root) return null;
  const meta = root["vote-metadata"] ?? {};
  const congress = toInt(text(meta.congress)) ?? 0;
  const session = /^2/.test(text(meta.session)) ? 2 : 1;
  const rollNumber = toInt(text(meta["rollcall-num"])) ?? 0;
  const time = meta["action-time"]?.["@_time-etz"];
  const totals = meta["vote-totals"]?.["totals-by-vote"] ?? {};
  const members: MemberVote[] = arr(root["vote-data"]?.["recorded-vote"]).map((rv: any) => {
    const leg = rv.legislator ?? {};
    return {
      memberId: leg["@_name-id"] ?? "",
      position: text(rv.vote),
      name: leg["@_unaccented-name"] ?? text(leg),
      party: leg["@_party"] ?? "",
      state: leg["@_state"] ?? "",
    };
  }).filter((m) => m.memberId);

  return {
    voteId: `house-${year}-${rollNumber}`,
    chamber: "house",
    congress,
    session,
    rollNumber,
    voteDate: houseDate(text(meta["action-date"]), time),
    question: text(meta["vote-question"]),
    voteType: text(meta["vote-type"]),
    result: text(meta["vote-result"]),
    description: text(meta["vote-desc"]),
    billId: normalizeBillRef(text(meta["legis-num"]), congress),
    yea: toInt(text(totals["yea-total"])),
    nay: toInt(text(totals["nay-total"])),
    present: toInt(text(totals["present-total"])),
    notVoting: toInt(text(totals["not-voting-total"])),
    sourceUrl,
    members,
  };
}

/** The Senate publishes a "menu" listing every vote number in a session. */
export function parseSenateMenu(xml: string): number[] {
  const doc = parseXml(xml);
  return arr(doc?.vote_summary?.votes?.vote)
    .map((v: any) => toInt(text(v.vote_number)))
    .filter((n): n is number => n !== null)
    .sort((a, b) => a - b);
}

export function parseSenateVote(xml: string, sourceUrl: string): RollCall | null {
  const doc = parseXml(xml);
  const root = doc?.roll_call_vote;
  if (!root) return null;
  const congress = toInt(text(root.congress)) ?? 0;
  const session = toInt(text(root.session)) ?? 1;
  const rollNumber = toInt(text(root.vote_number)) ?? 0;
  const docType = text(root.document?.document_type);
  const docNum = text(root.document?.document_number);
  const amendTo = text(root.amendment?.amendment_to_document_number);
  const count = root.count ?? {};
  const members: MemberVote[] = arr(root.members?.member).map((m: any) => ({
    memberId: text(m.lis_member_id),
    position: text(m.vote_cast),
    name: `${text(m.first_name)} ${text(m.last_name)}`.trim(),
    party: text(m.party),
    state: text(m.state),
  })).filter((m) => m.memberId);

  return {
    voteId: `senate-${congress}-${session}-${rollNumber}`,
    chamber: "senate",
    congress,
    session,
    rollNumber,
    voteDate: senateDate(text(root.vote_date)),
    question: text(root.vote_question_text) || text(root.question),
    voteType: text(root.majority_requirement),
    result: text(root.vote_result_text) || text(root.vote_result),
    description: text(root.vote_title) || text(root.vote_document_text),
    billId: normalizeBillRef(`${docType}${docNum}`, congress) ?? normalizeBillRef(amendTo, congress),
    yea: toInt(text(count.yeas)),
    nay: toInt(text(count.nays)),
    present: toInt(text(count.present)),
    notVoting: toInt(text(count.absent)),
    sourceUrl,
    members,
  };
}
