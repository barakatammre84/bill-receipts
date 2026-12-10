// The math behind "Where your federal taxes went". Runs only on the person's own device: nothing typed here is sent anywhere.
// Pure functions, so they can be tested (test/your-dollar.test.mjs).

const sumBrackets = (taxable, brackets) => {
  let tax = 0, low = 0;
  for (const [top, rate] of brackets) {
    const hi = top ?? Infinity;
    if (taxable > low) tax += (Math.min(taxable, hi) - low) * rate;
    low = hi;
  }
  return tax;
};

/**
 * A rough 2026 estimate for people paid by wages who take the standard deduction.
 * status: 'single' | 'married' | 'head'. wages2 is the second earner's wages (married only). kids: children under 17.
 */
export function estimateTaxes(T, { status = 'single', wages1 = 0, wages2 = 0, kids = 0 }) {
  const w1 = Math.max(0, Number(wages1) || 0), w2 = status === 'married' ? Math.max(0, Number(wages2) || 0) : 0;
  const wages = w1 + w2;
  const taxable = Math.max(0, wages - T.standard_deduction[status]);
  const before = sumBrackets(taxable, T.brackets[status]);
  // Child tax credit: $2,200 a child, reduced by $50 for each $1,000 (or part of it) of income over the limit.
  const over = Math.max(0, wages - T.child_credit.phaseout_start[status]);
  const credit = Math.max(0, kids * T.child_credit.per_child - Math.ceil(over / 1000) * T.child_credit.phaseout_per_1000);
  const income_tax = Math.max(0, before - credit); // the refundable part of the credit is left out: this receipt counts taxes paid
  const ss = T.social_security.rate * (Math.min(w1, T.social_security.wage_cap) + Math.min(w2, T.social_security.wage_cap));
  const medicare = T.medicare.rate * wages + T.medicare.additional_rate * Math.max(0, wages - T.medicare.additional_over[status]);
  return { income_tax: Math.round(income_tax), social_security: Math.round(ss), medicare: Math.round(medicare), taxable: Math.round(taxable) };
}

/** Splits a whole-dollar total across weights so the lines add up exactly (largest remainders get the extra dollars). */
export function splitDollars(total, items) {
  const sum = items.reduce((s, x) => s + x.weight, 0);
  if (!sum || total <= 0) return items.map((x) => ({ ...x, amount: 0 }));
  const raw = items.map((x) => ({ ...x, exact: (total * x.weight) / sum }));
  const out = raw.map((x) => ({ ...x, amount: Math.floor(x.exact) }));
  let left = Math.round(total) - out.reduce((s, x) => s + x.amount, 0);
  [...out].sort((a, b) => (b.exact - b.amount) - (a.exact - a.amount)).forEach((x) => { if (left > 0) { x.amount++; left--; } });
  return out.map(({ exact, ...x }) => x);
}

/**
 * Two tracks, so nothing is counted twice:
 *  - Payroll taxes go where the law sends them: Social Security tax to Social Security, Medicare tax to Medicare's hospital insurance.
 *  - Income tax is split across the rest of federal spending: everything except Social Security and the part of Medicare paid by the Medicare tax.
 */
export function taxReceipt(B, { income_tax = 0, social_security = 0, medicare = 0 }) {
  const general = B.spending
    .filter((s) => s.payroll_funded !== 'all')
    .map((s) => ({ id: s.id, name: s.name, set_by: s.set_by, weight: s.amount - (typeof s.payroll_funded === 'number' ? s.payroll_funded : 0) }));
  const income = splitDollars(Math.round(income_tax), general).sort((a, b) => b.weight - a.weight);
  const payroll = [
    { id: 'social_security', name: 'Social Security', set_by: 'standing_law', amount: Math.round(social_security) },
    { id: 'medicare_hi', name: 'Medicare hospital insurance (Part A)', set_by: 'standing_law', amount: Math.round(medicare) },
  ];
  const total = Math.round(income_tax) + Math.round(social_security) + Math.round(medicare);
  const ratio = B.totals.outlays / B.totals.receipts; // dollars spent for each dollar collected
  return {
    income, payroll, total,
    per_dollar: Math.round(ratio * 100) / 100,
    borrowed_alongside: Math.round(total * (ratio - 1)),
    borrowed_share: Math.round((B.totals.deficit / B.totals.outlays) * 1000) / 10,
  };
}
