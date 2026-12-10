// "Why Yes / Why No" from the official record, chosen by rule instead of by a person.
//
// Source: the Congressional Record on GovInfo. Each day's record lists, for every debate, the bills
// it is about and the members who spoke (with their official Bioguide IDs and party). We:
//   1. find the debates about this bill,
//   2. split the debate into each member's remarks,
//   3. look up how each speaker voted on the bill's roll call (House Clerk),
//   4. take the same number of speakers from each side, alternating parties, in speaking order,
//   5. quote each speaker's own words: the first sentence where they say why they support or oppose it.
// Nothing is paraphrased. Every quote links to the page of the Record it came from.

export interface Speaker { bioguide: string; parsedName: string; party: string; state: string; fullName: string; }
export interface Granule { title: string; htm: string; speakers: Speaker[]; }
export interface Quote { bioguide: string; name: string; party: string; state: string; vote: string; quote: string; src: string; }

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

/** Debates in one day's Congressional Record (package MODS file) that are about the given bill. */
export function findDebates(modsXml: string, type: string, number: number): Granule[] {
  const out: Granule[] = [];
  for (const it of modsXml.split(/(?=<relatedItem type="constituent")/).slice(1)) {
    const about = [...it.matchAll(/<bill congress="\d+" context="(HEADERLINE|FIRSTPARAGRAPH)" number="(\d+)" type="([A-Z]+)"/g)]
      .some((m) => m[3].toLowerCase() === type.toLowerCase() && Number(m[2]) === number);
    if (!about) continue;
    const htm = /xlink:href="([^"]+\.htm)"/.exec(it)?.[1];
    if (!htm) continue;
    const speakers: Speaker[] = [];
    for (const m of it.matchAll(/<congMember bioGuideId="([A-Z]\d{6})"[^>]*party="([A-Z])"[^>]*role="SPEAKING"[^>]*state="([A-Z]{2})"[^>]*>([\s\S]*?)<\/congMember>/g)) {
      const parsed = /<name type="parsed">([^<]+)<\/name>/.exec(m[4])?.[1] ?? "";
      const full = /<name type="authority-fnf">([^<]+)<\/name>/.exec(m[4])?.[1] ?? parsed;
      speakers.push({ bioguide: m[1], party: m[2], state: m[3], parsedName: decode(parsed).trim(), fullName: decode(full).trim() });
    }
    out.push({ title: decode(/<title>([^<]*)<\/title>/.exec(it)?.[1] ?? ""), htm, speakers });
  }
  return out;
}

/** Splits one debate page into each speaker's remarks, in order. */
export function splitRemarks(html: string): { name: string; text: string }[] {
  const text = decode(html.replace(/<[^>]+>/g, ""));
  const out: { name: string; text: string }[] = [];
  // Each turn starts on a new line: two spaces, "Mr. COLE." / "Ms. WILSON of Florida." / "The SPEAKER pro tempore."
  const re = /\n {2}((?:Mr|Ms|Mrs|Miss)\. [A-Z][A-Z'’ -]+(?: of [A-Z][A-Za-z ]+)?|The SPEAKER(?: pro tempore)?|The (?:Acting )?CHAIR(?:MAN)?|The Clerk|The PRESIDING OFFICER)\. /g;
  const marks = [...text.matchAll(re)];
  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].index! + marks[i][0].length;
    const end = i + 1 < marks.length ? marks[i + 1].index! : text.length;
    out.push({ name: marks[i][1], text: text.slice(start, end).replace(/\{time\}\s*\d+/g, " ").replace(/\[\[Page [A-Z]?\d+\]\]/g, " ").replace(/\s+/g, " ").trim() });
  }
  return out;
}

const REASON = /\b(I (?:rise|stand) (?:today )?(?:in|to) (?:strong )?(?:support|opposition|oppose)|I (?:strongly )?(?:support|oppose)\b|I urge (?:my colleagues|all Members|Members)\b|vote (?:yes|no|"yes"|"no"|``yes''|``no'')|this (?:bill|legislation|resolution|package|measure) (?:will|would|does|is|keeps|cuts|funds|fails|ensures|provides|has))/i;
const ABBR = /\b(Mr|Ms|Mrs|Dr|St|No|H\.R|U\.S|S|H\.Res|Jr|Sr)\./g;

/** A speaker's first sentence that gives a reason about the bill, with what follows, word for word. */
export function reasonQuote(remarks: string[], maxLen = 360): string | null {
  const candidates: string[] = [];
  for (const r of remarks) {
    const sentences = r.replace(ABBR, "$1\u2024").split(/(?<=[.!?])\s+(?=[A-Z``"])/).map((x) => x.replace(/\u2024/g, "."));
    const i = sentences.findIndex((x) => REASON.test(x) && !/\bamendment\b/i.test(x));
    if (i < 0) continue;
    let q = sentences[i];
    for (let j = i + 1; j < sentences.length && j <= i + 2 && q.length < 160; j++) {
      if (/\byield\b|\breserve\b/i.test(sentences[j])) break;
      q += " " + sentences[j];
    }
    q = q.replace(/^(?:Mr\.|Madam|Madame) (?:Speaker|Chair|Chairman|Chairwoman|President), /, "").replace(/``|''/g, '"');
    q = q.charAt(0).toUpperCase() + q.slice(1);
    candidates.push(q.length > maxLen ? q.slice(0, maxLen).replace(/\s+\S*$/, "") + " …" : q);
  }
  // "I urge my colleagues to support this bill." says which way, but not why. Prefer a reason.
  const generic = (q: string) => q.length < 90 && /^I urge|^I (?:strongly )?(?:support|oppose)/.test(q);
  return candidates.find((q) => !generic(q)) ?? candidates[0] ?? null;
}

/** Matches "Mr. COLE" in the text to the member list for that debate. */
function speakerFor(name: string, speakers: Speaker[]): Speaker | undefined {
  const norm = (s: string) => s.toUpperCase().replace(/[^A-Z ]/g, "").replace(/\s+/g, " ").trim();
  return speakers.find((s) => norm(s.parsedName) === norm(name));
}

/**
 * Picks the same number of speakers from each side of the vote (up to `max`), alternating parties
 * on each side, in the order they spoke. Returns who was chosen and a note on how.
 */
export function pickBothSides(
  granules: { granule: Granule; html: string }[],
  votes: Map<string, string>, // bioguide -> "Yea" | "Nay" | ...
  max = 3,
): { yes: Quote[]; no: Quote[]; note: string } {
  const seen = new Map<string, Quote>();
  for (const { granule, html } of granules) {
    const remarks = splitRemarks(html);
    for (const sp of granule.speakers) {
      if (seen.has(sp.bioguide)) continue;
      const mine = remarks.filter((r) => speakerFor(r.name, [sp])).map((r) => r.text);
      const quote = reasonQuote(mine);
      const vote = votes.get(sp.bioguide) ?? "";
      if (!quote || !/^(Yea|Aye|Nay|No)$/.test(vote)) continue;
      seen.set(sp.bioguide, { bioguide: sp.bioguide, name: sp.fullName, party: sp.party, state: sp.state, vote, quote, src: granule.htm });
    }
  }
  const all = [...seen.values()];
  // Speakers who gave a reason come before those who only said which way they'd vote.
  const generic = (q: Quote) => q.quote.length < 90 && /^I urge|^I (?:strongly )?(?:support|oppose)/.test(q.quote);
  const side = (yes: boolean) => {
    const list = all.filter((q) => /^(Yea|Aye)$/.test(q.vote) === yes);
    return [...alternate(list.filter((q) => !generic(q))), ...alternate(list.filter(generic))];
  };
  const yes = side(true), no = side(false);
  const n = Math.min(max, yes.length, no.length);
  const note = !all.length
    ? "No member's floor remarks on this bill were found in the Congressional Record yet."
    : n === 0
      ? `Only members who voted ${yes.length ? "Yes" : "No"} gave reasons on the floor, so no reasons are shown, to keep both sides equal.`
      : `${n} member${n > 1 ? "s" : ""} from each side, chosen by rule: speakers who voted Yes and No, alternating parties, in the order they spoke on the House floor. Quotes are their own words from the Congressional Record.`;
  return { yes: yes.slice(0, n), no: no.slice(0, n), note };
}

/** Alternates parties (R, D, R, D...) while keeping speaking order within each party. */
function alternate(list: Quote[]): Quote[] {
  const byParty = new Map<string, Quote[]>();
  for (const q of list) byParty.set(q.party, [...(byParty.get(q.party) ?? []), q]);
  const queues = [...byParty.values()];
  const out: Quote[] = [];
  while (queues.some((q) => q.length)) for (const q of queues) if (q.length) out.push(q.shift()!);
  return out;
}

/** House Clerk roll call XML -> bioguide -> vote. */
export function houseVotes(rollXml: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of rollXml.matchAll(/name-id="([A-Z]\d{6})"[^>]*>[^<]*<\/legislator>\s*<vote>([^<]+)<\/vote>/g)) m.set(r[1], r[2].trim());
  return m;
}
