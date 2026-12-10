import { describe, expect, it } from "vitest";
import { findDebates, houseVotes, pickBothSides, reasonQuote, splitRemarks } from "../factory/debate";

const MODS = `<mods>
<relatedItem type="constituent" ID="id-1" xlink:href="x">
 <titleInfo><title>EXAMPLE FUNDING ACT</title></titleInfo>
 <relatedItem type="otherFormat" xlink:href="https://www.govinfo.gov/content/pkg/CREC-2026-07-15/html/CREC-2026-07-15-pt1-PgH1.htm"/>
 <extension>
  <bill congress="119" context="HEADERLINE" number="8595" type="HR"/>
  <congMember bioGuideId="A000001" chamber="H" congress="119" party="R" role="SPEAKING" state="OK"><name type="parsed">Mr. ADAMS</name><name type="authority-fnf">Ann Adams</name></congMember>
  <congMember bioGuideId="B000002" chamber="H" congress="119" party="D" role="SPEAKING" state="CA"><name type="parsed">Ms. BROWN of California</name><name type="authority-fnf">Bea Brown</name></congMember>
  <congMember bioGuideId="C000003" chamber="H" congress="119" party="R" role="SPEAKING" state="TX"><name type="parsed">Mr. CRUZ</name><name type="authority-fnf">Carl Cruz</name></congMember>
 </extension>
</relatedItem>
<relatedItem type="constituent" ID="id-2" xlink:href="y"><titleInfo><title>OTHER</title></titleInfo>
 <relatedItem type="otherFormat" xlink:href="https://example.gov/other.htm"/><extension><bill congress="119" context="HEADERLINE" number="1" type="HR"/></extension></relatedItem>
</mods>`;

const HTML = `<pre>
  Mr. ADAMS. Mr. Speaker, I yield myself such time as I may consume.
  I rise in support of H.R. 8595. This bill keeps our embassies open and
funds security for our diplomats.
  Ms. BROWN of California. Madam Speaker, I rise in opposition to this bill.
It cuts global health programs by $2 billion.
{time} 1230
  Mr. CRUZ. Mr. Speaker, I urge adoption of my amendment, and I yield back.
  The SPEAKER pro tempore. The question is on passage.
</pre>`;

const ROLL = `<recorded-vote><legislator name-id="A000001" party="R">Adams</legislator><vote>Yea</vote></recorded-vote>
<recorded-vote><legislator name-id="B000002" party="D">Brown</legislator><vote>Nay</vote></recorded-vote>
<recorded-vote><legislator name-id="C000003" party="R">Cruz</legislator><vote>Nay</vote></recorded-vote>`;

describe("floor debate from the Congressional Record", () => {
  it("finds the debate about the bill and who spoke", () => {
    const g = findDebates(MODS, "hr", 8595);
    expect(g).toHaveLength(1);
    expect(g[0].speakers.map((s) => s.parsedName)).toEqual(["Mr. ADAMS", "Ms. BROWN of California", "Mr. CRUZ"]);
  });

  it("splits remarks by speaker and quotes reasons word for word", () => {
    const r = splitRemarks(HTML);
    expect(r.map((x) => x.name)).toEqual(["Mr. ADAMS", "Ms. BROWN of California", "Mr. CRUZ", "The SPEAKER pro tempore"]);
    expect(reasonQuote([r[0].text])).toBe("I rise in support of H.R. 8595. This bill keeps our embassies open and funds security for our diplomats.");
    expect(reasonQuote([r[2].text])).toBeNull(); // talking about an amendment, not the bill
  });

  it("takes the same number from each side, matched to the roll call", () => {
    const g = findDebates(MODS, "hr", 8595)[0];
    const r = pickBothSides([{ granule: g, html: HTML }], houseVotes(ROLL));
    expect(r.yes.map((q) => q.name)).toEqual(["Ann Adams"]);
    expect(r.no.map((q) => q.name)).toEqual(["Bea Brown"]);
    expect(r.no[0].quote).toBe("I rise in opposition to this bill. It cuts global health programs by $2 billion.");
  });

  it("shows nobody when only one side spoke", () => {
    const g = findDebates(MODS, "hr", 8595)[0];
    const votes = new Map([["A000001", "Yea"], ["B000002", "Yea"]]);
    const r = pickBothSides([{ granule: g, html: HTML }], votes);
    expect(r.yes).toHaveLength(0);
    expect(r.note).toMatch(/keep both sides equal/);
  });
});
