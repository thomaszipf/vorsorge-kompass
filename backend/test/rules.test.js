import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, addMonths, addYears, computeObligations, currentOffers, isValidDate, summarize, todayIn,
} from '../src/rules.js';

const occ = (over) => ({
  id: over.code, code: over.code, title_de: over.code, legal_ref: 'ref', kind: 'mandatory',
  first_before_start: true, first_followup_months: 12, followup_months: 36,
  post_exposure_offer: false, post_exposure_months: null, retention_years: 15, ...over,
});
const NOISE = occ({ code: 'noise-85' });
const LATE = occ({ code: 'wet-work', first_before_start: false, first_followup_months: 6, followup_months: 24 });
const DISPLAY = occ({ code: 'display-work', kind: 'offer', first_followup_months: 36, followup_months: 36 });
const CARC = occ({ code: 'carc', followup_months: 12, post_exposure_offer: true, post_exposure_months: 60, retention_years: 40 });
// As wish-generic in the catalog: the engine ignores the intervals (a Wunschvorsorge is a one-off).
const WISH = occ({ code: 'wish', kind: 'wish' });
const OCCS = [NOISE, LATE, DISPLAY, CARC, WISH];
const EMP = { id: 'e1', first_name: 'Max', last_name: 'Muster', personnel_no: 'P-1', exit_date: null };

const x = (code, start, end = null) => ({ occasion_id: code, start_date: start, end_date: end });
let n = 0;
const chk = (code, performed, extra = {}) => ({ id: `c${++n}`, occasion_id: code, performed_on: performed, next_due_on: null, supersedes_id: null, ...extra });
const off = (code, offered, response = 'pending', extra = {}) => ({
  id: `o${++n}`, employee_id: 'e1', occasion_id: code, offered_on: offered, response,
  responded_on: response === 'pending' ? null : offered, created_at: `2000-01-01T00:00:${String(n % 60).padStart(2, '0')}Z`, ...extra,
});
const one = (exposures, checks = [], offers = [], today = '2026-12-02', emp = EMP) => {
  const r = computeObligations(emp, exposures, OCCS, checks, offers, today);
  assert.equal(r.length, 1);
  return r[0];
};

describe('date arithmetic', () => {
  test('addMonths clamps to the end of the month', () => {
    assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
    assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
    assert.equal(addMonths('2026-03-31', 1), '2026-04-30');
    assert.equal(addMonths('2026-08-31', 6), '2027-02-28');
    assert.equal(addMonths('2026-01-15', 1), '2026-02-15');
  });
  test('addMonths across years and negative', () => {
    assert.equal(addMonths('2026-11-30', 3), '2027-02-28');
    assert.equal(addMonths('2026-12-02', 12), '2027-12-02');
    assert.equal(addMonths('2026-12-02', 36), '2029-12-02');
    assert.equal(addMonths('2026-03-31', -1), '2026-02-28');
    assert.equal(addMonths('2026-01-10', -13), '2024-12-10');
    assert.equal(addMonths('2026-05-05', 0), '2026-05-05');
  });
  test('addYears from leap day', () => {
    assert.equal(addYears('2024-02-29', 1), '2025-02-28');
    assert.equal(addYears('2024-02-29', 4), '2028-02-29');
    assert.equal(addYears('2010-06-30', 15), '2025-06-30');
  });
  test('addDays across months, years and DST change', () => {
    assert.equal(addDays('2026-12-02', 60), '2027-01-31');
    assert.equal(addDays('2026-03-28', 2), '2026-03-30');
    assert.equal(addDays('2026-10-24', 2), '2026-10-26');
    assert.equal(addDays('2024-02-28', 1), '2024-02-29');
    assert.equal(addDays('2026-01-01', -1), '2025-12-31');
  });
  test('isValidDate', () => {
    assert.ok(isValidDate('2024-02-29'));
    assert.ok(!isValidDate('2026-02-29'));
    assert.ok(!isValidDate('2026-13-01'));
    assert.ok(!isValidDate('2026-1-01'));
    assert.ok(!isValidDate('2026-12-02T00:00:00Z'));
    assert.ok(!isValidDate(null));
  });
  test('todayIn uses APP_NOW or the Berlin date', () => {
    assert.equal(todayIn('2026-12-02'), '2026-12-02');
    assert.equal(todayIn('2026-12-02T23:30:00+01:00'), '2026-12-02');
    assert.match(todayIn(undefined), /^\d{4}-\d{2}-\d{2}$/);
    assert.throws(() => todayIn('garbage'));
  });
});

describe('due_on', () => {
  test('first_before_start: due on the start date, no check yet', () => {
    const o = one([x('noise-85', '2027-03-01')]);
    assert.equal(o.due_on, '2027-03-01');
    assert.equal(o.last_check_on, null);
    assert.equal(o.status, 'ok');
    assert.equal(o.blocking, false);
  });
  test('not first_before_start: start + first_followup_months', () => {
    const o = one([x('wet-work', '2026-08-31')]);
    assert.equal(o.due_on, '2027-02-28');
  });
  test('first follow-up uses first_followup_months', () => {
    const o = one([x('noise-85', '2026-01-31')], [chk('noise-85', '2026-01-31')]);
    assert.equal(o.last_check_on, '2026-01-31');
    assert.equal(o.due_on, '2027-01-31');
  });
  test('later follow-ups use followup_months', () => {
    const o = one([x('noise-85', '2022-01-10')], [chk('noise-85', '2022-01-10'), chk('noise-85', '2023-01-05')]);
    assert.equal(o.due_on, '2026-01-05');
    assert.equal(o.status, 'overdue');
  });
  test('a shorter physician next_due_on wins', () => {
    const o = one([x('noise-85', '2026-01-01')], [chk('noise-85', '2026-01-01', { next_due_on: '2026-07-01' })]);
    assert.equal(o.due_on, '2026-07-01');
    assert.equal(o.due_basis, 'physician');
  });
  test('superseded checks are ignored', () => {
    const c1 = chk('noise-85', '2026-06-01');
    const c2 = chk('noise-85', '2026-05-01', { supersedes_id: c1.id });
    const o = one([x('noise-85', '2026-05-01')], [c1, c2]);
    assert.equal(o.last_check_on, '2026-05-01');
    assert.equal(o.due_on, '2027-05-01');
  });
  test('a superseded check alone leaves its correction as the only check', () => {
    const c1 = chk('noise-85', '2025-06-01');
    const c2 = chk('noise-85', '2025-06-02', { supersedes_id: c1.id });
    const o = one([x('noise-85', '2025-06-02')], [c1, c2]);
    // Two rows, but one counts: first follow-up interval (12), not 36.
    assert.equal(o.due_on, '2026-06-02');
  });
  test('checks of another occasion do not count', () => {
    const o = one([x('noise-85', '2026-01-01')], [chk('wet-work', '2026-01-01')]);
    assert.equal(o.last_check_on, null);
  });
});

describe('status', () => {
  test('overdue when due_on < today', () => {
    assert.equal(one([x('noise-85', '2025-01-01')], [chk('noise-85', '2025-12-01')]).status, 'overdue');
  });
  test('due_soon when due_on is today', () => {
    assert.equal(one([x('noise-85', '2025-12-02')], [chk('noise-85', '2025-12-02')]).status, 'due_soon');
  });
  test('due_soon at exactly today + 60 days, ok at + 61', () => {
    const first = chk('noise-85', '2025-01-01');
    const at60 = one([x('noise-85', '2025-01-01')], [first, chk('noise-85', '2026-01-01', { next_due_on: '2027-01-31' })]);
    assert.equal(at60.status, 'due_soon');
    const at61 = one([x('noise-85', '2025-01-01')], [first, chk('noise-85', '2026-01-01', { next_due_on: '2027-02-01' })]);
    assert.equal(at61.status, 'ok');
  });
  test('ended when the exposure ended and no post-exposure offer exists', () => {
    const o = one([x('noise-85', '2020-01-01', '2026-06-30')], [chk('noise-85', '2020-01-01')]);
    assert.equal(o.status, 'ended');
    assert.equal(o.due_on, null);
    assert.equal(o.blocking, false);
  });
  test('exposure ending in the future is still active', () => {
    const o = one([x('noise-85', '2020-01-01', '2027-06-30')], [chk('noise-85', '2026-06-01')]);
    assert.equal(o.status, 'ok');
  });
  test('the exit date ends open exposures', () => {
    const emp = { ...EMP, exit_date: '2026-10-01' };
    const o = one([x('noise-85', '2020-01-01')], [chk('noise-85', '2020-01-01')], [], '2026-12-02', emp);
    assert.equal(o.status, 'ended');
  });
});

describe('blocking', () => {
  test('mandatory, no check, today >= start: blocked', () => {
    const o = one([x('noise-85', '2026-12-02')]);
    assert.equal(o.blocking, true);
    assert.equal(o.status, 'due_soon');
  });
  test('mandatory, no check, start in the future: not blocked', () => {
    assert.equal(one([x('noise-85', '2026-12-03')]).blocking, false);
  });
  test('mandatory overdue: blocked', () => {
    const o = one([x('noise-85', '2020-01-01')], [chk('noise-85', '2020-01-01')]);
    assert.equal(o.status, 'overdue');
    assert.equal(o.blocking, true);
  });
  test('mandatory with a current check: not blocked', () => {
    assert.equal(one([x('noise-85', '2026-01-01')], [chk('noise-85', '2025-12-20')]).blocking, false);
  });
  test('mandatory not first_before_start, no check after start: blocked (rule "no check and today >= start")', () => {
    const o = one([x('wet-work', '2026-11-01')]);
    assert.equal(o.status, 'ok');
    assert.equal(o.blocking, true);
  });
  test('offer and wish never block', () => {
    const o = one([x('display-work', '2020-01-01')]);
    assert.equal(o.status, 'overdue');
    assert.equal(o.blocking, false);
    assert.equal(one([x('wish', '2020-01-01')]).blocking, false);
  });
  test('ended mandatory exposure does not block', () => {
    assert.equal(one([x('noise-85', '2020-01-01', '2021-01-01')]).blocking, false);
  });
});

describe('offers', () => {
  test('offer_state shows the latest offer and response', () => {
    const o1 = off('display-work', '2026-01-10');
    const o2 = off('display-work', '2026-01-10', 'declined', { responded_on: '2026-01-15' });
    const o = one([x('display-work', '2026-01-10')], [], [o1, o2]);
    assert.deepEqual(o.offer_state, { offer_id: o2.id, offered_on: '2026-01-10', response: 'declined', responded_on: '2026-01-15' });
  });
  test('a declined offer does not end the duty: due again at the interval', () => {
    const o = one([x('display-work', '2023-01-10')], [], [off('display-work', '2023-01-10'), off('display-work', '2023-01-10', 'declined')]);
    assert.equal(o.due_on, '2026-01-10');
    assert.equal(o.status, 'overdue');
  });
  test('a pending offer does not move the due date (it answers it): status offered', () => {
    const o = one([x('display-work', '2026-12-12')], [], [off('display-work', '2026-11-27')]);
    assert.equal(o.due_on, '2026-12-12');
    assert.equal(o.status, 'offered');
  });
  test('first interval after a declined offer uses first_followup_months, later ones followup_months', () => {
    const late = occ({ code: 'late-offer', kind: 'offer', first_followup_months: 12, followup_months: 36 });
    const r = computeObligations(EMP, [{ occasion_id: 'late-offer', start_date: '2024-01-01' }], [late], [],
      [off('late-offer', '2024-01-01', 'declined'), off('late-offer', '2025-01-01', 'declined')], '2026-12-02');
    assert.equal(r[0].due_on, '2028-01-01');
    const r1 = computeObligations(EMP, [{ occasion_id: 'late-offer', start_date: '2024-01-01' }], [late], [],
      [off('late-offer', '2025-11-05', 'declined')], '2026-12-02');
    assert.equal(r1[0].due_on, '2026-11-05');
  });
  test('an accepted offer without check keeps the date, status offered', () => {
    const o = one([x('display-work', '2026-11-01')], [], [off('display-work', '2026-11-01'), off('display-work', '2026-11-01', 'accepted')]);
    assert.equal(o.due_on, '2026-11-01');
    assert.equal(o.status, 'offered');
  });
  test('offers do not move the date of a mandatory check', () => {
    const o = one([x('noise-85', '2026-11-01')], [], [off('noise-85', '2026-11-01', 'declined')]);
    assert.equal(o.due_on, '2026-11-01');
    assert.equal(o.blocking, true);
  });
  test('currentOffers keeps the latest row per (employee, occasion, offered_on)', () => {
    const a = off('display-work', '2026-01-01');
    const b = off('display-work', '2026-01-01', 'declined');
    const c = off('display-work', '2026-02-01');
    const r = currentOffers([a, b, c]).map((o) => o.id).sort();
    assert.deepEqual(r, [b.id, c.id].sort());
  });
});

describe('post-exposure offers', () => {
  // CARC: followup 12 months, post-exposure 60 months. PE36: both 36 (as in the catalog).
  test('due = end + post_exposure_months when that is earlier than last check + followup', () => {
    const pe = occ({ code: 'pe', followup_months: 36, post_exposure_offer: true, post_exposure_months: 36 });
    const r = computeObligations(EMP, [{ occasion_id: 'pe', start_date: '2015-01-01', end_date: '2026-06-30' }], [pe],
      [chk('pe', '2026-06-01')], [], '2026-12-02');
    assert.equal(r[0].post_exposure, true);
    assert.equal(r[0].due_on, '2029-06-01', 'last check + 36 is earlier than end + 36');
    const r2 = computeObligations(EMP, [{ occasion_id: 'pe', start_date: '2015-01-01', end_date: '2026-06-30' }], [pe], [], [], '2026-12-02');
    assert.equal(r2[0].due_on, '2029-06-30', 'no check: end + 36');
  });
  test('the earlier of end + n and last check + followup_months (decision 2026-12-02)', () => {
    const o = one([x('carc', '2015-01-01', '2026-06-30')], [chk('carc', '2026-01-01')]);
    assert.equal(o.post_exposure, true);
    assert.equal(o.due_on, '2027-01-01');
    assert.equal(o.status, 'due_soon');
    assert.equal(o.blocking, false);
  });
  test('no check at all: end + post_exposure_months', () => {
    const o = one([x('carc', '2015-01-01', '2026-06-30')]);
    assert.equal(o.due_on, '2031-06-30');
  });
  test('a declined post-exposure offer starts the next interval', () => {
    const o = one([x('carc', '2010-01-01', '2015-12-31')], [], [off('carc', '2020-12-31', 'declined')]);
    assert.equal(o.due_on, '2021-12-31', 'min(offer + 60, offer + 12)');
    assert.equal(o.status, 'overdue');
  });
  test('a pending post-exposure offer does not move the date, status offered', () => {
    const o = one([x('carc', '2010-01-01', '2015-12-31')], [], [off('carc', '2020-12-31')]);
    assert.equal(o.due_on, '2020-12-31');
    assert.equal(o.offer_state.response, 'pending');
    assert.equal(o.status, 'offered');
  });
  test('a later physician date does not extend the post-exposure followup interval', () => {
    const o = one([x('carc', '2010-01-01', '2015-12-31')], [chk('carc', '2021-03-01', { next_due_on: '2027-03-01' })]);
    assert.equal(o.due_on, '2022-03-01', 'min(check + 60, check + 12); the later physician date does not count');
    assert.equal(o.due_basis, 'rule');
  });
  test('a shorter physician date wins in the post-exposure phase', () => {
    const o = one([x('carc', '2010-01-01', '2015-12-31')], [chk('carc', '2021-03-01', { next_due_on: '2021-09-01' })]);
    assert.equal(o.due_on, '2021-09-01');
    assert.equal(o.due_basis, 'physician');
  });
  test('the exit date starts the post-exposure phase', () => {
    const emp = { ...EMP, exit_date: '2026-11-30' };
    const o = one([x('carc', '2020-01-01')], [chk('carc', '2026-01-15')], [], '2026-12-02', emp);
    assert.equal(o.post_exposure, true);
    assert.equal(o.due_on, '2027-01-15');
    assert.equal(o.exposure_end, '2026-11-30');
  });
});

describe('several occasions and summary', () => {
  test('one row per occasion; several exposures of one occasion merge', () => {
    const r = computeObligations(EMP, [x('noise-85', '2026-01-01', '2026-03-01'), x('noise-85', '2026-03-02'), x('display-work', '2026-01-01')],
      OCCS, [chk('noise-85', '2026-01-01')], [], '2026-12-02');
    assert.equal(r.length, 2);
    const noise = r.find((o) => o.occasion_code === 'noise-85');
    assert.equal(noise.due_on, '2027-01-01');
    assert.equal(noise.exposure_start, '2026-01-01');
  });
  test('rows are sorted by due_on and carry the obligation shape', () => {
    const r = computeObligations(EMP, [x('noise-85', '2027-05-01'), x('display-work', '2027-01-01')], OCCS, [], [], '2026-12-02');
    assert.deepEqual(r.map((o) => o.occasion_code), ['display-work', 'noise-85']);
    for (const key of ['employee_id', 'employee_name', 'personnel_no', 'occasion_code', 'occasion_title', 'kind', 'legal_ref',
      'last_check_on', 'due_on', 'status', 'blocking', 'offer_state']) {
      assert.ok(key in r[0], key);
    }
    assert.equal(r[0].employee_name, 'Max Muster');
  });
  test('summarize: earliest due date, worst status, blocked', () => {
    const r = computeObligations(EMP, [x('noise-85', '2026-12-01'), x('display-work', '2027-06-01')], OCCS, [], [], '2026-12-02');
    assert.deepEqual(summarize(r), { next_due_on: '2026-12-01', status: 'overdue', blocked: true });
    assert.deepEqual(summarize([]), { next_due_on: null, status: 'ok', blocked: false });
  });
  test('summarize ranks offered above ok and done below ok', () => {
    assert.equal(summarize([{ due_on: null, status: 'done', blocking: false }, { due_on: '2027-01-01', status: 'offered', blocking: false }]).status, 'offered');
    assert.equal(summarize([{ due_on: null, status: 'done', blocking: false }, { due_on: '2029-01-01', status: 'ok', blocking: false }]).status, 'ok');
    assert.equal(summarize([{ due_on: null, status: 'done', blocking: false }, { due_on: null, status: 'ended', blocking: false }]).status, 'done');
  });
});

// Version 0.5, rule changes 1 to 6. Each test
// reproduces a finding of the role review of 2026-12-04 and failed before the fix.
describe('0.5 rule 1: the physician date only shortens', () => {
  test('a physician date 5 years out does not extend the maximum (review probe)', () => {
    const o = one([x('noise-85', '2020-01-01')], [chk('noise-85', '2020-01-01', { next_due_on: '2031-01-01' })], [], '2026-12-04');
    assert.equal(o.due_on, '2021-01-01');
    assert.equal(o.due_basis, 'rule');
    assert.equal(o.status, 'overdue');
    assert.equal(o.blocking, true);
  });
  test('a physician date after a later follow-up is capped by followup_months', () => {
    const o = one([x('noise-85', '2022-01-10')], [chk('noise-85', '2022-01-10'), chk('noise-85', '2023-01-05', { next_due_on: '2028-01-05' })]);
    assert.equal(o.due_on, '2026-01-05');
    assert.equal(o.due_basis, 'rule');
  });
  test('post-exposure: a physician date after the AMR limit is capped', () => {
    const pe = occ({ code: 'pe', followup_months: 36, post_exposure_offer: true, post_exposure_months: 36 });
    const r = computeObligations(EMP, [{ occasion_id: 'pe', start_date: '2015-01-01', end_date: '2026-06-30' }], [pe],
      [chk('pe', '2026-06-01', { next_due_on: '2035-06-01' })], [], '2026-12-02');
    assert.equal(r[0].due_on, '2029-06-01');
    assert.equal(r[0].due_basis, 'rule');
  });
  test('due_basis names the rule that set due_on', () => {
    assert.equal(one([x('noise-85', '2027-03-01')]).due_basis, 'start');
    assert.equal(one([x('noise-85', '2026-01-31')], [chk('noise-85', '2026-01-31')]).due_basis, 'rule');
    assert.equal(one([x('carc', '2015-01-01', '2026-06-30')]).due_basis, 'post_exposure');
    assert.equal(one([x('noise-85', '2020-01-01', '2026-06-30')]).due_basis, null);
  });
});

describe('0.5 rule 2: exposure episodes', () => {
  test('a check 1 year before the start does not count (review probe)', () => {
    const o = one([x('noise-85', '2026-12-01')], [chk('noise-85', '2025-12-01')]);
    assert.equal(o.due_on, '2026-12-01');
    assert.equal(o.due_basis, 'start');
    assert.equal(o.blocking, true);
  });
  test('a check up to 3 months before the start counts, one day earlier does not', () => {
    assert.equal(one([x('noise-85', '2026-12-01')], [chk('noise-85', '2026-09-01')]).blocking, false);
    assert.equal(one([x('noise-85', '2026-12-01')], [chk('noise-85', '2026-08-31')]).blocking, true);
  });
  test('re-hire after a gap: the first-Vorsorge rule applies again', () => {
    const o = one([x('noise-85', '2018-01-01', '2022-01-01'), x('noise-85', '2024-06-01')],
      [chk('noise-85', '2018-01-01'), chk('noise-85', '2019-01-01')]);
    assert.equal(o.due_on, '2024-06-01');
    assert.equal(o.due_basis, 'start');
    assert.equal(o.status, 'overdue');
    assert.equal(o.blocking, true);
    assert.equal(o.episode_start, '2024-06-01');
    assert.equal(o.exposure_start, '2018-01-01');
  });
  test('rows without a gap form one episode', () => {
    const o = one([x('noise-85', '2026-01-01', '2026-03-01'), x('noise-85', '2026-03-02')], [chk('noise-85', '2026-01-01')]);
    assert.equal(o.episode_start, '2026-01-01');
    assert.equal(o.due_on, '2027-01-01');
    assert.equal(o.blocking, false);
  });
  test('a pause of more than one day starts a new episode', () => {
    const o = one([x('noise-85', '2025-01-01', '2025-06-01'), x('noise-85', '2026-11-01')], [chk('noise-85', '2025-01-01')]);
    assert.equal(o.episode_start, '2026-11-01');
    assert.equal(o.due_on, '2026-11-01');
    assert.equal(o.blocking, true);
  });
  test('a declined offer before the episode window does not count', () => {
    const o = one([x('display-work', '2020-01-01', '2021-01-01'), x('display-work', '2026-10-01')], [], [off('display-work', '2020-01-01', 'declined')]);
    assert.equal(o.due_on, '2026-10-01');
    assert.equal(o.due_basis, 'start');
  });
  test('post-exposure: only checks of the last episode count', () => {
    const o = one([x('carc', '2010-01-01', '2012-01-01'), x('carc', '2020-01-01', '2026-06-30')], [chk('carc', '2011-01-01')]);
    assert.equal(o.post_exposure, true);
    assert.equal(o.due_on, '2031-06-30', 'no check in the last episode: end + 60');
    assert.equal(o.due_basis, 'post_exposure');
  });
});

describe('0.5 rule 3: distinct check dates', () => {
  test('two checks on the same day count once (review probe)', () => {
    const o = one([x('noise-85', '2025-01-01')], [chk('noise-85', '2025-01-01'), chk('noise-85', '2025-01-01')]);
    assert.equal(o.due_on, '2026-01-01', 'first follow-up (12), not 36');
  });
  test('a check and a declined offer on the same day count once', () => {
    const late = occ({ code: 'late-offer', kind: 'offer', first_followup_months: 12, followup_months: 36 });
    const r = computeObligations(EMP, [{ occasion_id: 'late-offer', start_date: '2025-01-01' }], [late],
      [chk('late-offer', '2025-01-01')], [off('late-offer', '2025-01-01', 'declined')], '2026-12-02');
    assert.equal(r[0].due_on, '2026-01-01', 'first follow-up (12), not 36');
  });
  test('same-day duplicates: the shorter physician date counts', () => {
    const o = one([x('noise-85', '2026-06-01')],
      [chk('noise-85', '2026-06-01', { next_due_on: '2027-03-01' }), chk('noise-85', '2026-06-01', { next_due_on: '2026-12-01' })]);
    assert.equal(o.due_on, '2026-12-01');
    assert.equal(o.due_basis, 'physician');
  });
});

describe('0.5 rule 4: status offered', () => {
  test('an offer without answer is not overdue forever (review probe)', () => {
    const o = one([x('display-work', '2023-01-10')], [], [off('display-work', '2023-01-10', 'declined'), off('display-work', '2025-12-15')]);
    assert.equal(o.due_on, '2026-01-10');
    assert.equal(o.status, 'offered');
    assert.equal(o.blocking, false);
  });
  test('an accepted offer covers the due date until the check', () => {
    const before = one([x('display-work', '2023-01-10')], [chk('display-work', '2023-01-10')], [off('display-work', '2024-01-05', 'accepted')]);
    assert.equal(before.status, 'offered');
    const after = one([x('display-work', '2023-01-10')], [chk('display-work', '2023-01-10'), chk('display-work', '2024-01-20')],
      [off('display-work', '2024-01-05', 'accepted')]);
    assert.equal(after.status, 'due_soon');
    assert.equal(after.due_on, '2027-01-20');
  });
  test('an offer older than the last event does not cover the current date', () => {
    const o = one([x('display-work', '2021-01-10')], [chk('display-work', '2021-01-10'), chk('display-work', '2022-01-05')],
      [off('display-work', '2021-12-01')]);
    assert.equal(o.due_on, '2025-01-05');
    assert.equal(o.status, 'overdue');
  });
  test('a mandatory occasion is never offered, only performed', () => {
    const o = one([x('noise-85', '2026-11-01')], [], [off('noise-85', '2026-11-01')]);
    assert.equal(o.status, 'overdue');
    assert.equal(o.blocking, true);
  });
  test('offered: no count as overdue in summarize', () => {
    const o = one([x('display-work', '2023-01-10')], [], [off('display-work', '2023-01-10', 'declined'), off('display-work', '2025-12-15')]);
    assert.equal(summarize([o]).status, 'offered');
  });
});

describe('0.5 rule 5: the second Vorsorge counts from the start of the activity', () => {
  test('Dec-1 start, Dec-3 check: due Dec-1 next year (review probe)', () => {
    const o = one([x('noise-85', '2025-12-01')], [chk('noise-85', '2025-12-03')]);
    assert.equal(o.due_on, '2026-12-01');
    assert.equal(o.due_basis, 'rule');
  });
  test('a late first check does not move the second date (review probe)', () => {
    const o = one([x('noise-85', '2026-01-01')], [chk('noise-85', '2026-10-01')]);
    assert.equal(o.due_on, '2027-01-01');
  });
  test('a first check before the start: second date from the start', () => {
    const o = one([x('wet-work', '2026-01-31')], [chk('wet-work', '2025-12-15')]);
    assert.equal(o.due_on, '2026-07-31');
  });
  test('first check after the second date: next date from that check', () => {
    const o = one([x('noise-85', '2024-01-01')], [chk('noise-85', '2025-06-01')]);
    assert.equal(o.due_on, '2026-06-01');
    assert.equal(o.due_basis, 'rule');
  });
});

describe('0.5 rule 6: Wunschvorsorge is a one-off', () => {
  test('wish without check: due at the request date, never blocking', () => {
    const o = one([x('wish', '2026-11-20')]);
    assert.equal(o.due_on, '2026-11-20');
    assert.equal(o.due_basis, 'start');
    assert.equal(o.status, 'overdue');
    assert.equal(o.blocking, false);
  });
  test('wish after its check: status done, no further date (review probe)', () => {
    const o = one([x('wish', '2025-01-01')], [chk('wish', '2025-01-20')]);
    assert.equal(o.status, 'done');
    assert.equal(o.due_on, null);
    assert.equal(o.due_basis, null);
    assert.equal(o.last_check_on, '2025-01-20');
  });
  test('a new request after a gap is due again', () => {
    const o = one([x('wish', '2024-01-01', '2024-02-01'), x('wish', '2026-11-25')], [chk('wish', '2024-01-20')]);
    assert.equal(o.status, 'overdue');
    assert.equal(o.due_on, '2026-11-25');
  });
});
