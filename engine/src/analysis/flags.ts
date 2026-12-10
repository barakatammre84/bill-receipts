// "Receipts": rule-based flags computed from the official record.
//
// Ground rules (so the app stays credible and nonpartisan):
//  1. No AI and no opinions here. Every flag is a plain rule applied the same way to every bill,
//     no matter who sponsored it or which party is in charge.
//  2. Every flag carries the exact official text that triggered it, so anyone can check it.
//  3. Explanations describe what happened and why it matters for transparency. They never say
//     whether the bill is good or bad.
import type { BillAction, ParsedBill } from "../sources/billstatus";
import { daysBetween } from "../lib/util";

export interface Flag {
  flag: string;
  label: string;
  explanation: string;
  evidence: string;
  evidenceDate: string | null;
}

// Library of Congress action codes
const PASSED_HOUSE = "8000";
const PASSED_SENATE = "17000";
const REPORTED = ["5000", "14000"];
const INTRODUCED = ["1000", "10000"];

const LAWMAKING_TYPES = new Set(["hr", "s", "hjres", "sjres"]);

// Bills that pay for the government or the military. A "no" vote on one of these can mean a
// shutdown or a lapse in defense programs, so other measures are often attached to them.
const MUST_PASS_PATTERNS: [RegExp, string][] = [
  [/continuing appropriations/i, "a stopgap funding bill (continuing resolution)"],
  [/consolidated appropriations|\bomnibus\b/i, "a combined (omnibus) funding bill"],
  [/national defense authorization/i, "the yearly defense bill (NDAA)"],
  [/appropriations act,?\s*(19|20)\d{2}/i, "a government funding bill"],
  [/\bdebt limit\b/i, "a debt-limit bill"],
];

function passages(actions: BillAction[]): BillAction[] {
  return actions.filter((a) => a.code === PASSED_HOUSE || a.code === PASSED_SENATE);
}

function chamberOf(a: BillAction): string {
  return a.code === PASSED_SENATE ? "Senate" : "House";
}

function normTitle(t: string): string {
  return t
    .toLowerCase()
    .replace(/\bof (19|20)\d{2}\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const SMALL_WORDS = new Set(["and", "of", "the", "for", "from", "on", "to", "in", "a", "an", "with", "by", "at"]);

/**
 * Congress often lists the same measure twice: a nickname ("SAFE Research Act") and its spelled-out
 * name ("Securing American Funding and Expertise from Adversarial Research Exploitation Act").
 * Count each measure once so we never overstate.
 */
export function countDistinctMeasures(titles: string[]): number {
  const initials = (t: string) =>
    t
      .split(/[\s-]+/)
      .filter((w) => w && !SMALL_WORDS.has(w.toLowerCase()))
      .map((w) => w.replace(/[^A-Za-z0-9]/g, "")[0] ?? "")
      .join("")
      .toUpperCase();
  let duplicates = 0;
  for (const t of titles) {
    const acronym = t.split(/\s+/)[0].replace(/[^A-Za-z0-9]/g, "");
    if (acronym.length < 2 || acronym !== acronym.toUpperCase() || !/[A-Z]/.test(acronym)) continue;
    if (titles.some((other) => other !== t && initials(other).startsWith(acronym))) duplicates++;
  }
  return Math.max(1, titles.length - duplicates);
}

function fmtEvidence(a: BillAction): string {
  return `${a.date} — ${a.text}`;
}

export function computeFlags(bill: ParsedBill): Flag[] {
  const flags: Flag[] = [];
  const passed = passages(bill.actions);
  const isLawmaking = LAWMAKING_TYPES.has(bill.type);

  // 1. Other bills folded in
  if (bill.foldedInTitles.length > 0) {
    const n = countDistinctMeasures(bill.foldedInTitles);
    flags.push({
      flag: "folded_in",
      label: `Includes ${n} other named ${n === 1 ? "act" : "acts"}`,
      explanation:
        "Congress's own records list separately named acts inside this bill, so they pass or fail together in a single vote. You may agree with some parts and not others.",
      evidence: `Titles listed by Congress for portions of this bill: ${bill.foldedInTitles.join("; ")}`,
      evidenceDate: null,
    });
  }

  // 2. Must-pass vehicle
  // Only the bill's own name counts. Long legal titles often just mention an older funding law
  // ("...the Consolidated Appropriations Act, 2024..."), which does not make this bill one.
  const ownNames = [bill.title, ...bill.introducedTitles].filter((t) => !/^(to|a bill to|a joint resolution)\b/i.test(t));
  const isOwnName = (re: RegExp, t: string) => {
    const m = re.exec(t);
    return !!m && !/\bthe\s+$/i.test(t.slice(0, m.index));
  };
  for (const [re, what] of isLawmaking ? MUST_PASS_PATTERNS : []) {
    if (ownNames.some((t) => isOwnName(re, t))) {
      flags.push({
        flag: "must_pass",
        label: "Must-pass bill",
        explanation: `This is ${what}. Voting against it can mean a government shutdown or lost funding, so it is harder for lawmakers to vote no. That makes it worth checking what else is attached.`,
        evidence: `Title: ${bill.title}`,
        evidenceDate: null,
      });
      break;
    }
  }

  // 3. Passed with no recorded vote — only if that chamber NEVER held a roll call on this bill.
  //    (A bill can pass by voice vote early on, then get a recorded vote later as a bigger package.)
  for (const a of passed) {
    const chamber = chamberOf(a);
    const chamberHadRollCall = bill.actions.some((x) => x.rolls.some((r) => r.chamber.toLowerCase() === chamber.toLowerCase()));
    if (/voice vote|unanimous consent|without objection/i.test(a.text) && !chamberHadRollCall) {
      flags.push({
        flag: "no_recorded_vote",
        label: `Passed the ${chamber} with no recorded vote`,
        explanation:
          "Members did not each go on record with a yes or no. There is no public list showing how your representatives voted on this.",
        evidence: fmtEvidence(a),
        evidenceDate: a.date,
      });
      break;
    }
  }

  // 4. House "suspension of the rules"
  const suspension = passed.find((a) => /suspend the rules/i.test(a.text));
  if (suspension) {
    flags.push({
      flag: "suspension",
      label: "Passed under the House fast-track rule",
      explanation:
        "Under 'suspension of the rules', debate is limited to 40 minutes, no changes are allowed, and two-thirds of members must agree. It is mostly used for bills expected to have wide support.",
      evidence: fmtEvidence(suspension),
      evidenceDate: suspension.date,
    });
  }

  // 5. Quick passage after filing
  const introduced = bill.actions.find((a) => INTRODUCED.includes(a.code))?.date || bill.introducedDate;
  const firstPass = passed[0];
  if (isLawmaking && introduced && firstPass) {
    const days = daysBetween(introduced, firstPass.date);
    if (days >= 0 && days <= 3) {
      flags.push({
        flag: "quick_passage",
        label: days === 0 ? "Passed the same day it was filed" : `Passed ${days} day${days === 1 ? "" : "s"} after it was filed`,
        explanation:
          "There was very little time between when the bill was filed and when it passed. Short windows leave the public, and many lawmakers, little time to read the text.",
        evidence: `Introduced ${introduced}; ${fmtEvidence(firstPass)}`,
        evidenceDate: firstPass.date,
      });
    }
  }

  // 6. No committee report before passage.
  //    Skipped for bundled or renamed bills: their contents often went through committee under
  //    other bill numbers, and we only flag what we can prove from this bill's own record.
  const renamed = bill.introducedTitles.length > 0 && !bill.introducedTitles.some((t) => normTitle(t) === normTitle(bill.title));
  if (isLawmaking && firstPass && bill.foldedInTitles.length === 0 && !renamed) {
    const reportedBefore = bill.actions.some((a) => REPORTED.includes(a.code) && a.date <= firstPass.date);
    if (!reportedBefore) {
      flags.push({
        flag: "no_committee_report",
        label: "Passed without a committee report",
        explanation:
          "Usually a committee studies a bill, can change it, and publishes a report explaining it before the full vote. No committee report was filed for this bill before it passed.",
        evidence: `No 'Reported' action appears before ${firstPass.date}. First passage: ${fmtEvidence(firstPass)}`,
        evidenceDate: firstPass.date,
      });
    }
  }

  // 7. No official cost estimate
  if (isLawmaking && firstPass && bill.cbo.length === 0) {
    flags.push({
      flag: "no_cost_estimate",
      label: "No official cost estimate",
      explanation:
        "The Congressional Budget Office (CBO), Congress's nonpartisan scorekeeper, has not published a cost estimate for this bill, so there is no official number for what it costs taxpayers.",
      evidence: `Bill passed (${fmtEvidence(firstPass)}) and the official record lists no CBO cost estimates.`,
      evidenceDate: firstPass.date,
    });
  }

  // 8. Name changed after filing (common when a bill is used as a "shell" for something else)
  if (renamed) {
    flags.push({
      flag: "title_changed",
      label: "Name changed after it was filed",
      explanation:
        "This bill's name is different from when it was first filed. Sometimes that is a small update. Sometimes Congress swaps in very different contents under the same bill number. Compare the original and current names.",
      evidence: `Filed as: "${bill.introducedTitle}" — Now called: "${bill.title}"`,
      evidenceDate: null,
    });
  }

  return flags;
}
