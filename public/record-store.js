// "My record": every vote a person casts on this site, kept only on this device (localStorage).
// Nothing here is sent to our server; the anonymous vote itself goes to /api/vote as before.
//
// Each entry: { id, title, label, chamber, date, result, choice, url, ts }
//   id      the official roll call id, such as "house-2026-343" (matches /api/lawmakers vote_id)
//   choice  'yea' | 'nay' | 'unsure'
const KEY = 'record:v1';

export function getRecord() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { list = []; }
  return Array.isArray(list) ? list : [];
}

export function saveToRecord(entry) {
  if (!entry?.id || !entry.choice) return getRecord();
  const list = getRecord().filter((x) => x.id !== entry.id);
  list.unshift({ ...entry, ts: Date.now() });
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, 500))); } catch { /* storage full or blocked */ }
  return list;
}

export function removeFromRecord(id) {
  const list = getRecord().filter((x) => x.id !== id);
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* ignore */ }
  return list;
}

export function clearRecord() {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}

export const choiceOf = (id) => getRecord().find((x) => x.id === id)?.choice || null;

// Counts how often a lawmaker voted the way the person did, on votes where both took a side.
const SIDE = { Yea: 'yea', Aye: 'yea', Nay: 'nay', No: 'nay' };
export function matchScore(record, votesById, memberId) {
  let agreed = 0, compared = 0, missed = 0;
  for (const r of record) {
    if (r.choice !== 'yea' && r.choice !== 'nay') continue;
    const pos = votesById.get(r.id)?.positions?.[memberId];
    if (!pos) continue;
    const side = SIDE[pos];
    if (!side) { missed += 1; continue; }
    compared += 1;
    if (side === r.choice) agreed += 1;
  }
  return { agreed, compared, missed };
}
