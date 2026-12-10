import { describe, expect, it } from "vitest";
import { familyLine, familyMoney } from "../factory/household";
import type { Section } from "../factory/textscan";

const sec = (sec: string, text: string, heading = ""): Section => ({ division: "", divisionName: "", sec, heading, text });

describe("Parts of a bill that touch a family's money", () => {
  it("finds programs by official name or legal reference, with the bill's words", () => {
    const A = familyMoney([
      sec("", "Table of contents. Sec. 3. Medicare."),
      sec("2", "Section 24(h)(2) of the Internal Revenue Code of 1986 is amended by striking ‘‘$2,200’’ and inserting ‘‘$2,500’’.", "CHILD TAX CREDIT"),
      sec("3", "Section 1834(m)(4)(E) of the Social Security Act (42 U.S.C. 1395m(m)(4)(E)) is amended by striking ‘‘January 1, 2027’’ and inserting ‘‘April 1, 2027’’.", "TELEHEALTH"),
      sec("4", "For the special supplemental nutrition program for women, infants, and children (WIC), $7,000,000,000."),
    ]);
    expect(A.map((a) => a.id)).toEqual(["taxes", "food", "health"]);
    expect(A[0].programs[0]).toMatchObject({ name: "Child tax credit", where: "Sec. 2", heading: "CHILD TAX CREDIT" });
    expect(A[2].programs.map((p) => p.name)).toEqual(["Medicare"]); // the table of contents doesn't count
    expect(A[2].programs[0].quote).toMatch(/1834\(m\)\(4\)\(E\) of the Social Security Act .*April 1, 2027/);
    expect(familyLine(A)).toBe("Your taxes (Child tax credit) · Food help (WIC) · Health care (Medicare)");
  });
  it("finds nothing in a bill that names none of these programs", () => {
    expect(familyMoney([sec("1", "This Act may be cited as the Post Office Naming Act. The facility shall be known as the John Doe Post Office.")])).toEqual([]);
    expect(familyLine([])).toBeNull();
  });
});
