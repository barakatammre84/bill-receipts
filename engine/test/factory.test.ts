import { describe, expect, it } from "vitest";
import { cleanBillText, extractAmounts, findHidden, splitSections, vehicleFinding } from "../factory/textscan";
import { checkBalance, checkFreshness, checkNumbers, checkWording, moneyInText } from "../factory/checks";
import { openTextUrl } from "../factory/run-helpers";

// Lines as pdftotext -layout prints a House bill: margin line numbers, page furniture, split words.
const RAW = `
g:\\VHLD\\120826\\D120826.071.xml (1099954|8)
December 8, 2026 (6:34 p.m.)
VerDate Mar 15 2010 18:34 Dec 08, 2026 Jkt 000000 PO 00000 Frm 00094
                                 1             DIVISION A—FURTHER CONTINUING
                                 2             APPROPRIATIONS ACT, 2027
                                 3      ‘‘SEC. 168. Notwithstanding section 106, during
                                 4 fiscal year 2027, section 251(b)(2)(F)(i)(VIII) of the Bal-
                                 5 anced Budget Act shall be applied by substituting
                                 6 ‘$5,150,000,000’ for ‘$2,950,000,000’.
                                 7             DIVISION C—MILITARY CONSTRUCTION
                                 8      SEC. 412. None of the funds made available by this
                                 9 Act may be used by the Secretary of Veterans Affairs to
                                10 report a person without the order of a judge.
                                11             DIVISION D—HEALTH
                                12 SEC. 101. EXTENSION FOR COMMUNITY HEALTH CENTERS.
                                13 ‘‘(L) $1,134,246,575 for the period beginning on Janu-
                                14 ary 1, 2027, by striking ‘‘December 31, 2026’’ and inserting ‘‘March 31, 2027’’.
                                15             DIVISION G—CHARLOTTE WOODWARD ORGAN
                                16             TRANSPLANT DISCRIMINATION PREVENTION ACT
                                17 SEC. 104. PROHIBITION OF DISCRIMINATION.
                                18 A covered entity shall not deny an organ transplant.
                               154
`;
const TITLE = "Further Continuing Appropriations, Legislative Branch, Military Construction and Veterans Affairs, and Extensions Act, 2027";

describe("bill text scan", () => {
  const sections = splitSections(cleanBillText(RAW));

  it("drops page furniture, margin numbers and split words", () => {
    const all = sections.map((s) => s.text).join(" ");
    expect(all).not.toMatch(/VerDate|D120826|Jkt/);
    expect(all).toContain("Balanced Budget Act");
    expect(all).toContain("January 1, 2027");
  });

  it("knows which division and section each part is in", () => {
    expect(sections.map((s) => `${s.division}:${s.sec}`)).toEqual(["A:168", "C:412", "D:101", "G:104"]);
    expect(sections[2].heading).toBe("EXTENSION FOR COMMUNITY HEALTH CENTERS");
    expect(sections[3].divisionName).toBe("Charlotte Woodward Organ Transplant Discrimination Prevention Act");
  });

  it("finds the easy-to-miss details with exact words and place", () => {
    const f = findHidden(sections, TITLE);
    const kinds = f.map((x) => `${x.kind}@${x.where}`);
    expect(kinds).toContain("override@Division A, Sec. 168");
    expect(kinds).toContain("amount_change@Division A, Sec. 168");
    expect(kinds).toContain("spending_limit@Division C, Sec. 412");
    expect(kinds).toContain("deadline_change@Division D, Sec. 101");
    expect(kinds).toContain("add_on@Division G");
    expect(f.find((x) => x.kind === "amount_change")!.detail).toBe("$2.95 billion → $5.15 billion");
    expect(f.find((x) => x.kind === "deadline_change")!.detail).toBe("December 31, 2026 → March 31, 2027");
    // Health extensions are covered by "Extensions" in the bill's name.
    expect(kinds).not.toContain("add_on@Division D");
  });

  it("checks a receipt's numbers against the bill text", () => {
    const amounts = extractAmounts(sections);
    const facts = [
      { id: "ok", text: "Community health centers get $1.13 billion.", label: "bill_text" },
      { id: "raise", text: "The cap rises by $2.2 billion.", label: "bill_text" },
      { id: "wrong", text: "Community health centers get $1.5 billion.", label: "bill_text" },
      { id: "committee", text: "The committee summary puts the total at $173.2 billion.", label: "bill_text" },
      { id: "other", text: "$9 trillion from somewhere else.", label: "news" },
    ];
    const r = checkNumbers(facts, amounts, sections, []);
    expect(r.filter((x) => x.fact === "ok").every((x) => x.ok)).toBe(true);
    expect(r.filter((x) => x.fact === "raise").every((x) => x.ok)).toBe(true);
    expect(r.find((x) => x.fact === "wrong")!.ok).toBe(false);
    expect(r.some((x) => x.fact === "committee" || x.fact === "other")).toBe(false);
  });
});

describe("receipt checks", () => {
  it("reads rounded dollar figures", () => {
    expect(moneyInText("$1.13 billion and $720 million")).toEqual([
      { raw: "$1.13 billion", value: 1.13e9, tolerance: 5e6 },
      { raw: "$720 million", value: 720e6, tolerance: 0.5e6 },
    ]);
  });
  it("flags unequal sides and news sources", () => {
    const r = checkBalance([{ text: "a".repeat(20) }, { text: "b".repeat(20) }], [{ text: "c".repeat(35), label: "news" }]);
    expect(r.map((x) => x.ok)).toEqual([false, true, false]);
  });
  it("flags judging words", () => {
    expect(checkWording([{ name: "x", text: "A historic giveaway." }])[0].message).toContain("historic, giveaway");
    expect(checkWording([{ name: "x", text: "Funds health centers." }])[0].ok).toBe(true);
  });
  it("notices when Congress acted after the receipt was checked", () => {
    expect(checkFreshness("2026-12-10", "2026-12-11", "Passed Senate.", [])[0].ok).toBe(false);
    expect(checkFreshness("2026-12-10", "2026-12-09", "Passed House.", [])[0].ok).toBe(true);
  });
  it("uses GovInfo for Congress.gov bill text", () => {
    expect(openTextUrl("https://www.congress.gov/119/bills/hr1964/BILLS-119hr1964ih.pdf")).toBe(
      "https://www.govinfo.gov/content/pkg/BILLS-119hr1964ih/html/BILLS-119hr1964ih.htm",
    );
  });
  it("notices when a bill number was first used for a different bill", () => {
    expect(vehicleFinding("H.R. 1520", "Charlotte Woodward Organ Transplant Discrimination Prevention Act", TITLE)!.kind).toBe("vehicle");
    expect(vehicleFinding("H.R. 9", "Military Construction Appropriations Act, 2027", TITLE)).toBeNull();
  });
});
