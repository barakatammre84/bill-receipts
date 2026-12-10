// Finds the congressional district for a street address using the U.S. Census Bureau's free geocoder.
// The address is passed straight through: it is never saved, logged or written to the database.
// https://geocoding.geo.census.gov/geocoder/Geocoding_Services_API.html

// Census numbers states by FIPS code; our data uses postal abbreviations.
const FIPS = {
  '01': 'AL', '02': 'AK', '04': 'AZ', '05': 'AR', '06': 'CA', '08': 'CO', '09': 'CT', '10': 'DE', '11': 'DC', '12': 'FL',
  '13': 'GA', '15': 'HI', '16': 'ID', '17': 'IL', '18': 'IN', '19': 'IA', '20': 'KS', '21': 'KY', '22': 'LA', '23': 'ME',
  '24': 'MD', '25': 'MA', '26': 'MI', '27': 'MN', '28': 'MS', '29': 'MO', '30': 'MT', '31': 'NE', '32': 'NV', '33': 'NH',
  '34': 'NJ', '35': 'NM', '36': 'NY', '37': 'NC', '38': 'ND', '39': 'OH', '40': 'OK', '41': 'OR', '42': 'PA', '44': 'RI',
  '45': 'SC', '46': 'SD', '47': 'TN', '48': 'TX', '49': 'UT', '50': 'VT', '51': 'VA', '53': 'WA', '54': 'WV', '55': 'WI',
  '56': 'WY', '60': 'AS', '66': 'GU', '69': 'MP', '72': 'PR', '78': 'VI',
};

// The 119th Congress serves until noon Eastern on Jan 3, 2027. Several states drew new maps for the
// 120th Congress, so the same address can be in a different district after that date
// (for example 1100 Congress Ave, Austin is TX-37 today and TX-10 from Jan 3, 2027).
// "ACS2025_Current" returns 119th Congress districts; "Current_Current" returns 120th.
// When members.json and the ZIP files move to the 120th Congress, this date switch moves with them.
const NEW_CONGRESS = Date.parse('2027-01-03T17:00:00Z');
const vintageFor = (now) => (now < NEW_CONGRESS ? 'ACS2025_Current' : 'Current_Current');

export async function districtForAddress(address, now = Date.now()) {
  const u = new URL('https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress');
  u.searchParams.set('address', address);
  u.searchParams.set('benchmark', 'Public_AR_Current');
  u.searchParams.set('vintage', vintageFor(now));
  u.searchParams.set('layers', '54'); // congressional districts only
  u.searchParams.set('format', 'json');
  const res = await fetch(u, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`census ${res.status}`);
  return parseCensus(await res.json());
}

// Pulled out so it can be tested without the network.
export function parseCensus(data) {
  const match = data?.result?.addressMatches?.[0];
  if (!match) return { found: false };
  const geos = match.geographies || {};
  const key = Object.keys(geos).find((k) => /Congressional Districts/i.test(k));
  const cd = key && geos[key]?.[0];
  if (!cd) return { found: false };
  const st = FIPS[cd.STATE];
  const field = Object.keys(cd).find((k) => /^CD\d+$/.test(k));
  const raw = field ? cd[field] : cd.BASENAME;
  // "00" = at-large state, "98" = non-voting delegate (DC, territories). Both are "-0" in our data.
  const n = /^\d+$/.test(raw) ? Number(raw) : 0;
  if (!st) return { found: false };
  const zip = match.addressComponents?.zip || (match.matchedAddress || '').match(/(\d{5})\s*$/)?.[1] || null;
  return { found: true, district: `${st}-${n === 98 || n === 99 ? 0 : n}`, zip, matched: match.matchedAddress || '' };
}
