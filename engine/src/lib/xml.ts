import { XMLParser } from "fast-xml-parser";

// One parser for every government XML feed.
// - Keeps all values as text (so "00299" stays "00299").
// - Keeps attributes (House votes put member IDs in attributes).
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: true,
  htmlEntities: true,
});

export function parseXml(xml: string): any {
  return parser.parse(xml);
}
