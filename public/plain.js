// Plain-language lines for House and Senate procedure, and short true encouragements.
// The official wording stays one tap away (the "Official vote record" link on each vote).

// What kind of vote it was, in everyday words.
const QUESTIONS = [
  [/suspend the rules/i, 'Fast-track vote (needs two-thirds to pass)'],
  [/^on passage/i, 'Final vote on the bill'],
  [/recommit/i, 'Vote to send it back to committee'],
  [/ordering the previous question/i, 'Vote to end debate on the rules for a bill'],
  [/agreeing to the resolution/i, 'Vote on the resolution'],
  [/agreeing to the amendment/i, 'Vote on a change to the bill'],
  [/concur/i, "Vote to accept the other chamber's changes"],
  [/conference report/i, 'Vote on the final House-Senate deal'],
  [/cloture/i, 'Vote to end debate (needs 60 senators)'],
  [/nomination/i, 'Vote to confirm a nominee'],
  [/veto/i, 'Vote to override a veto (needs two-thirds)'],
  [/table/i, 'Vote to set it aside'],
];
export function plainQuestion(q) {
  const hit = QUESTIONS.find(([re]) => re.test(q || ''));
  return hit ? hit[1] : (q || '');
}

// "Needed two-thirds. Got 58%." for votes that need a supermajority.
export function supermajorityNote(v) {
  const yea = Number(v?.yea), nay = Number(v?.nay);
  if (!(yea + nay > 0)) return '';
  const pct = Math.round((yea / (yea + nay)) * 100);
  if (/suspend the rules|veto/i.test(v.question || '')) return `Needed two-thirds of those voting. Got ${pct}%.`;
  if (/cloture/i.test(v.question || '')) return `Needed 60 votes. Got ${yea}.`;
  return '';
}

// The "latest step" lines Congress.gov shows, rewritten where the meaning is routine.
const ACTIONS = [
  [/motion to reconsider laid on the table/i, 'The vote is final (the routine motion to revisit it was set aside).'],
  [/^received in the senate/i, 'Sent to the Senate. It has not voted yet.'],
  [/placed on the union calendar|placed on the house calendar/i, 'Ready for a House vote; not yet scheduled.'],
  [/presented to president/i, 'Sent to the President to sign or veto.'],
  [/became public law|signed by president/i, 'Signed into law.'],
  [/referred to the/i, 'Sent to a committee for review.'],
];
export function plainAction(text) {
  const hit = ACTIONS.find(([re]) => re.test(text || ''));
  return hit ? hit[1] : null;
}

// Short, true encouragements shown after someone takes part. Each one rests on a source we can name.
export const CHEERS = [
  { text: 'Saved to your record. Each vote you add makes your match score with your lawmakers more accurate.' },
  { text: 'Congressional staff say a personal message from a constituent carries far more weight than a form letter.', src: 'https://www.congressfoundation.org/revitalizing-congress/communicating-with-congress/how-capitol-hill-is-coping-with-the-surge-in-citizen-advocacy', who: 'Congressional Management Foundation' },
  { text: 'A House member represents about 761,000 people. You just told one of them where you stand on the record.', src: 'https://www.census.gov/data/tables/2020/dec/2020-apportionment-data.html', who: 'U.S. Census Bureau, 2020' },
  { text: 'People take part more when they see friends taking part. Sharing your receipt helps others start.', src: 'https://today.ucsd.edu/story/facebook_fuels_the_friend_vote', who: 'UC San Diego study' },
];
export function cheer(i) {
  const n = Number(localStorage.getItem('cheer') || '0');
  const c = CHEERS[(i ?? n) % CHEERS.length];
  try { localStorage.setItem('cheer', String(n + 1)); } catch { /* ignore */ }
  return c;
}
export const cheerHtml = (c, esc) =>
  `<p class="cheer">${esc(c.text)}${c.src ? ` <a href="${esc(c.src)}" target="_blank" rel="noopener">${esc(c.who)}</a>` : ''}</p>`;
