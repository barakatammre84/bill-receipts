// The math behind the payday receipt. Runs only on the person's device. Pure functions, tested in test/payday.test.mjs.
import { estimateTaxes } from './your-dollar-math.js';

export const PERIODS = { weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 };
export const EVERY_WORDS = { weekly: 'every week', biweekly: 'every two weeks', semimonthly: 'twice a month (1st and 15th)', monthly: 'once a month' };

/** Federal taxes on one paycheck, from the yearly estimate spread evenly across the year's paychecks. */
export function paycheckTaxes(T, { every = 'biweekly', gross = 0, status = 'single', kids = 0 }) {
  const n = PERIODS[every] || 26;
  const pay = Math.max(0, Number(gross) || 0);
  const year = estimateTaxes(T, { status, wages1: pay * n, kids });
  const per = (x) => Math.round((x / n) * 100) / 100;
  const income_tax = per(year.income_tax);
  // Payroll taxes are a flat share of each paycheck, so work them out per paycheck (exact to the cent).
  const c = (x) => Math.round(x * 100) / 100;
  const social_security = c(T.social_security.rate * Math.min(pay, T.social_security.wage_cap / n));
  const medicare = c(T.medicare.rate * pay + T.medicare.additional_rate * Math.max(0, pay - T.medicare.additional_over[status] / n));
  const total = Math.round((income_tax + social_security + medicare) * 100) / 100;
  return { periods: n, gross: pay, income_tax, social_security, medicare, total, after: Math.round((pay - total) * 100) / 100, yearly: year };
}

const iso = (d) => d.toISOString().slice(0, 10);
const utc = (s) => new Date(`${s}T12:00:00Z`);

/** The payday after `day` (YYYY-MM-DD). Semimonthly means the 1st and the 15th. */
export function nextPayday(day, every) {
  const d = utc(day);
  if (every === 'weekly') d.setUTCDate(d.getUTCDate() + 7);
  else if (every === 'biweekly') d.setUTCDate(d.getUTCDate() + 14);
  else if (every === 'semimonthly') { if (d.getUTCDate() < 15) d.setUTCDate(15); else { d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); } }
  else { const want = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(Math.min(want, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())); }
  return iso(d);
}

/** The payday before `day`: the start of "since your last payday". */
export function previousPayday(day, every) {
  const d = utc(day);
  if (every === 'weekly') d.setUTCDate(d.getUTCDate() - 7);
  else if (every === 'biweekly') d.setUTCDate(d.getUTCDate() - 14);
  else if (every === 'semimonthly') { if (d.getUTCDate() > 15) d.setUTCDate(15); else if (d.getUTCDate() > 1) d.setUTCDate(1); else { d.setUTCDate(15); d.setUTCMonth(d.getUTCMonth() - 1); } }
  else d.setUTCMonth(d.getUTCMonth() - 1);
  return iso(d);
}

/** A repeating calendar reminder (.ics) that opens the payday receipt. Works in Apple, Google and Outlook calendars. */
export function paydayCalendar(first, every, url) {
  const day = first.replace(/-/g, '');
  const rule = every === 'weekly' ? 'FREQ=WEEKLY'
    : every === 'biweekly' ? 'FREQ=WEEKLY;INTERVAL=2'
    : every === 'semimonthly' ? 'FREQ=MONTHLY;BYMONTHDAY=1,15'
    : 'FREQ=MONTHLY';
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Our Civics//Payday receipt//EN', 'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT', `UID:payday-${day}@ourcivics.us`, `DTSTAMP:${day}T000000Z`,
    `DTSTART;VALUE=DATE:${day}`, `RRULE:${rule}`,
    'SUMMARY:Payday receipt: where my federal taxes went',
    `DESCRIPTION:See where this paycheck's federal taxes go and what Congress did since your last payday: ${url}`,
    `URL:${url}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Payday receipt', 'TRIGGER:PT9H', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}
