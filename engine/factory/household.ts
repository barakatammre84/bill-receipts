// Finds the parts of a bill that touch a household's money: taxes, benefits, health coverage, fees.
//
// Same ground rules as textscan.ts: no AI and no opinions. Each area is a fixed list of official
// program names and legal references, applied the same way to every bill. A match means the
// section names that program; it does not say whether a family gains or pays. The exact words
// and the section number come with every match so anyone can check.

import { whereOf, type Section } from "./textscan";

export interface Area {
  id: string;
  label: string; // plain name shown to people
  explanation: string;
  programs: [string, RegExp][]; // [plain program name, pattern in the bill text]
}

const IRC = "(?:of|under) the Internal Revenue Code(?: of 1986)?";
const irc = (n: string) => `section ${n}(?:\\([a-zA-Z0-9]+\\))* ${IRC}`;

export const AREAS: Area[] = [
  {
    id: "taxes", label: "Your taxes",
    explanation: "Names a part of the federal tax code that sets what households owe or get back.",
    programs: [
      ["Child tax credit", new RegExp(`child tax credit|${irc("24")}`, "i")],
      ["Earned income tax credit", new RegExp(`earned income (?:tax )?credit|${irc("32")}`, "i")],
      ["Standard deduction", /standard deduction/i],
      ["Income tax rates", new RegExp(`section 1\\([a-j]\\)(?:\\([a-zA-Z0-9]+\\))* ${IRC}|income tax rates?`, "i")],
      ["Health insurance tax credit", new RegExp(`premium tax credit|${irc("36B")}`, "i")],
      ["Tips or overtime pay", /qualified tips|qualified overtime compensation/i],
    ],
  },
  {
    id: "food", label: "Food help",
    explanation: "Names a federal food program that families use.",
    programs: [
      ["SNAP (food stamps)", /supplemental nutrition assistance program|food and nutrition act of 2008/i],
      ["WIC (mothers, babies, young children)", /special supplemental nutrition program for women, infants, and children/i],
      ["School meals", /school lunch|school breakfast|child nutrition programs/i],
    ],
  },
  {
    id: "health", label: "Health care",
    explanation: "Names a public health coverage program or its payments.",
    programs: [
      ["Medicare", /\bMedicare\b|title XVIII of the Social Security Act|[Ss]ection 18\d\d[A-Z]?(?:[–-]\d+)?(?:\([^)]{1,4}\))* of the Social Security Act/],
      ["Medicaid", /\bMedicaid\b|title XIX of the Social Security Act|[Ss]ection 19\d\d[A-Z]?(?:[–-]\d+)?(?:\([^)]{1,4}\))* of the Social Security Act/],
      ["Children's health insurance (CHIP)", /children['’]s health insurance program|title XXI of the Social Security Act/i],
      ["Community health centers", /community health center/i],
      ["Telehealth", /telehealth/i],
    ],
  },
  {
    id: "retirement", label: "Social Security and disability",
    explanation: "Names Social Security retirement, disability or Supplemental Security Income.",
    programs: [
      ["Social Security benefits", /title II of the Social Security Act|old-age, survivors, and disability insurance/i],
      ["Supplemental Security Income (SSI)", /supplemental security income|title XVI of the Social Security Act/i],
    ],
  },
  {
    id: "veterans", label: "Veterans' benefits",
    explanation: "Names benefits or care for veterans.",
    programs: [
      ["Veterans' disability pay and pensions", /compensation and pensions|veterans['’]? (?:disability )?compensation/i],
      ["Veterans' health care", /Veterans Health Administration|medical services[^.]{0,40}veterans|hospital care[^.]{0,40}veterans/i],
      ["GI Bill and readjustment", /readjustment benefits|educational assistance[^.]{0,40}veterans/i],
    ],
  },
  {
    id: "housing", label: "Housing and energy bills",
    explanation: "Names help with rent, home heating or cooling, or flood insurance.",
    programs: [
      ["Rental assistance (housing vouchers)", /tenant-based rental assistance|housing choice voucher|section 8 of the United States Housing Act/i],
      ["Help with heating and cooling bills (LIHEAP)", /low-income home energy assistance/i],
      ["Flood insurance", /national flood insurance program|national flood insurance act/i],
    ],
  },
  {
    id: "school", label: "School and student loans",
    explanation: "Names college aid or student loans.",
    programs: [
      ["Pell Grants", /pell grant/i],
      ["Student loans", /federal direct (?:stafford )?loan|student loan/i],
    ],
  },
  {
    id: "kids", label: "Child care and young children",
    explanation: "Names child care help or early learning programs.",
    programs: [
      ["Child care help", /child care and development block grant|child care assistance/i],
      ["Head Start", /Head Start/],
    ],
  },
  {
    id: "jobs", label: "Paychecks and jobs",
    explanation: "Names unemployment benefits, or pay for federal workers and service members.",
    programs: [
      ["Unemployment benefits", /unemployment compensation|unemployment insurance/i],
      ["Military pay", /basic pay[^.]{0,60}(?:members of the (?:Army|Navy|Air Force|Marine Corps|uniformed services)|armed forces)|military pay/i],
      ["Federal workers' pay", /rates? of basic pay[^.]{0,80}(?:employees|federal)|federal employees?['’]? pay/i],
    ],
  },
  {
    id: "fees", label: "Fees and charges",
    explanation: "Sets or changes a fee that people or businesses pay to the government.",
    programs: [
      ["Government fees", /(?:fees?|user fees?) (?:shall|may) be (?:charged|collected|assessed|increased|imposed)|(?:increase|establish|adjust)s? (?:the |a )?fee/i],
    ],
  },
];

const clip = (s: string, n = 240) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + " …" : s);

/** The sentence around a match, cut to a readable length. */
function sentenceAt(text: string, index: number): string {
  const dot = text.lastIndexOf(". ", index);
  let start = Math.max(dot === -1 ? 0 : dot + 2, index - 160, 0);
  if (start > 0 && /\w/.test(text[start - 1] ?? "")) start = text.indexOf(" ", start) + 1 || start; // start at a whole word
  const endDot = text.indexOf(". ", index + 80); // not at "U.S.C." right after the match
  const end = Math.min(endDot === -1 ? text.length : endDot + 1, index + 200);
  return (start > 0 ? "… " : "") + clip(text.slice(start, end).trim());
}

export interface FamilyArea {
  id: string;
  label: string;
  explanation: string;
  programs: { name: string; count: number; places: string[]; quote: string; where: string; heading: string }[];
}

/** One entry per area the bill touches, with each program it names, how many sections, and the first place's words. */
export function familyMoney(sections: Section[]): FamilyArea[] {
  const out: FamilyArea[] = [];
  const numbered = sections.some((s) => s.sec);
  for (const a of AREAS) {
    const programs: FamilyArea["programs"] = [];
    for (const [name, re] of a.programs) {
      const places: string[] = [];
      let first: { quote: string; where: string; heading: string } | null = null;
      for (const s of sections) {
        if (!s.sec && numbered) continue; // tables of contents and headings, not law
        const m = re.exec(s.text);
        if (!m) continue;
        const where = whereOf(s);
        if (!places.includes(where)) places.push(where);
        if (!first) first = { quote: sentenceAt(s.text, m.index), where, heading: s.heading };
      }
      if (first) {
        programs.push({ name, count: places.length, places: places.slice(0, 8), ...first });
      }
    }
    if (programs.length) out.push({ id: a.id, label: a.label, explanation: a.explanation, programs });
  }
  return out;
}

/** "Food help (SNAP, WIC) · Health care (Medicare)" for the one-line summary. */
export function familyLine(areas: FamilyArea[]): string | null {
  if (!areas.length) return null;
  return areas.map((a) => `${a.label} (${a.programs.map((p) => p.name.replace(/ \(.*\)$/, "")).join(", ")})`).join(" · ");
}
