// Planning engine (spec section 3). Pure functions, no database access.
// All dates are `YYYY-MM-DD` strings. Month arithmetic is calendar-correct:
// 2026-01-31 + 1 month = 2026-02-28.

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const DUE_SOON_DAYS = 60;

export function isValidDate(s) {
  if (typeof s !== 'string') return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parts(s) {
  const m = DATE_RE.exec(s);
  if (!m) throw new Error(`invalid date: ${s}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function fmt(y, m, d) {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function addMonths(date, months) {
  const [y, m, d] = parts(date);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12 + 12) % 12 + 1;
  return fmt(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

export function addYears(date, years) {
  return addMonths(date, years * 12);
}

export function addDays(date, days) {
  const [y, m, d] = parts(date);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

const maxDate = (a, b) => (a == null ? b : b == null ? a : a > b ? a : b);
const minDate = (a, b) => (a == null ? b : b == null ? a : a < b ? a : b);

/** Today in Europe/Berlin, or APP_NOW (first 10 characters) when given. */
export function todayIn(appNow, timeZone = 'Europe/Berlin') {
  if (appNow) {
    const s = String(appNow).slice(0, 10);
    if (!isValidDate(s)) throw new Error(`APP_NOW is not an ISO date: ${appNow}`);
    return s;
  }
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date());
}

/** Ids of checks that a later correction supersedes. */
export function supersededIds(checks) {
  return new Set(checks.filter((c) => c.supersedes_id).map((c) => c.supersedes_id));
}

/**
 * Groups offer rows by (employee, occasion, offered_on); the latest row (created_at, then
 * array order) of each group counts. Returns the latest rows.
 */
export function currentOffers(offers) {
  const groups = new Map();
  offers.forEach((o, i) => {
    const key = `${o.employee_id}|${o.occasion_id}|${o.offered_on}`;
    const prev = groups.get(key);
    const stamp = o.created_at instanceof Date ? o.created_at.toISOString() : String(o.created_at ?? '');
    if (!prev || stamp > prev.stamp || (stamp === prev.stamp && i > prev.i)) {
      groups.set(key, { row: o, stamp, i });
    }
  });
  return [...groups.values()].map((g) => g.row);
}

/** Months before the start of the activity in which a Vorsorge counts (AMR 2.1 Nr. 3 (1)). */
export const FIRST_WINDOW_MONTHS = 3;

/**
 * Merges the exposure rows of one occasion into episodes. An episode is a run of rows without
 * a gap: a row continues the episode when it starts on or before the day after the episode end.
 * Each row ends at the earlier of its end_date and the exit date. Returns episodes sorted by
 * start: [{start, end, rows}] with end null for an open episode.
 */
export function exposureEpisodes(exposures, exitDate = null) {
  const rows = exposures
    .map((x) => ({ x, start: x.start_date, end: minDate(x.end_date ?? null, exitDate ?? null) }))
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  const episodes = [];
  for (const r of rows) {
    const cur = episodes.at(-1);
    if (cur && (cur.end == null || r.start <= addDays(cur.end, 1))) {
      cur.end = cur.end == null || r.end == null ? null : maxDate(cur.end, r.end);
      cur.rows.push(r.x);
    } else {
      episodes.push({ start: r.start, end: r.end, rows: [r.x] });
    }
  }
  return episodes;
}

/**
 * Events (checks and, where they count, declined offers) as one entry per distinct date,
 * sorted by date. `next_due_on` is the shortest physician date of the checks on that date;
 * `has_check` says whether a check is among them.
 */
function distinctEvents(checks, declinedOffers) {
  const byDate = new Map();
  const get = (date) => {
    let e = byDate.get(date);
    if (!e) byDate.set(date, (e = { date, next_due_on: null, has_check: false }));
    return e;
  };
  for (const c of checks) {
    const e = get(c.performed_on);
    e.has_check = true;
    e.next_due_on = minDate(e.next_due_on, c.next_due_on ?? null);
  }
  for (const o of declinedOffers) get(o.offered_on);
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/**
 * The earlier of a rule date and the physician date of the last event. The physician may only
 * shorten (AMR 2.1 Nr. 3 (4)). The physician date counts only when the last event is a check;
 * after a declined offer the maximum interval applies (AMR 2.1 Nr. 3 (9)).
 * Returns {due, basis}.
 */
function withPhysician(ruleDue, ruleBasis, last) {
  const doc = last && last.has_check ? last.next_due_on : null;
  if (doc != null && (ruleDue == null || doc <= ruleDue)) return { due: doc, basis: 'physician' };
  return { due: ruleDue, basis: ruleDue == null ? null : ruleBasis };
}

/**
 * Computes one obligation per (employee, occasion code) that has an exposure.
 *
 * employee:  {id, first_name, last_name, personnel_no, exit_date}
 * exposures: [{occasion_id, start_date, end_date}]
 * occasions: [{id, code, title_de, kind, legal_ref, first_before_start, first_followup_months,
 *              followup_months, post_exposure_offer, post_exposure_months}]
 * checks:    [{id, occasion_id, performed_on, next_due_on, supersedes_id}]
 * offers:    [{id, occasion_id, offered_on, response, responded_on, created_at}]
 * today:     'YYYY-MM-DD'
 *
 * The caller passes effective rows only (no voided rows); superseded checks are ignored here.
 */
export function computeObligations(employee, exposures, occasions, checks, offers, today) {
  const occById = new Map(occasions.map((o) => [o.id, o]));
  const codeOf = (occasionId) => occById.get(occasionId)?.code;
  const superseded = supersededIds(checks);
  const validChecks = checks.filter((c) => !superseded.has(c.id));
  const latestOffers = currentOffers(offers.filter((o) => o.employee_id === undefined || o.employee_id === employee.id));
  const soonLimit = addDays(today, DUE_SOON_DAYS);
  const byDateField = (f) => (a, b) => (a[f] < b[f] ? -1 : a[f] > b[f] ? 1 : 0);

  // Group exposures by occasion code.
  const byCode = new Map();
  for (const x of exposures) {
    const occ = occById.get(x.occasion_id);
    if (!occ) continue;
    let g = byCode.get(occ.code);
    if (!g) byCode.set(occ.code, (g = []));
    g.push(x);
  }

  const result = [];
  for (const [code, rows] of byCode) {
    const episodes = exposureEpisodes(rows, employee.exit_date ?? null);
    const isActive = (e) => e.end == null || e.end > today;
    // The current episode: the earliest one that has not ended (it can start in the future),
    // else the last one.
    const episode = episodes.find(isActive) ?? episodes.at(-1);
    const active = isActive(episode);
    // The occasion of the latest row that has started carries the rules (a future row does
    // not select the rules of today).
    const started = episode.rows.filter((x) => x.start_date <= today);
    const ruleRow = (started.length > 0 ? started : episode.rows.slice(0, 1))
      .reduce((a, b) => (b.start_date >= a.start_date ? b : a));
    const occ = occById.get(ruleRow.occasion_id);
    const firstStart = rows.map((x) => x.start_date).reduce(minDate, null);

    const occChecks = validChecks
      .filter((c) => codeOf(c.occasion_id) === code)
      .sort(byDateField('performed_on'));
    const lastCheck = occChecks.at(-1) ?? null;
    const occOffers = latestOffers
      .filter((o) => codeOf(o.occasion_id) === code)
      .sort(byDateField('offered_on'));
    const lastOffer = occOffers.at(-1) ?? null;

    // A check or an offer counts for the episode only from 3 months before its start
    // (AMR 2.1 Nr. 3 (1)). Older ones belong to an earlier episode.
    const windowStart = addMonths(episode.start, -FIRST_WINDOW_MONTHS);
    const epChecks = occChecks.filter((c) => c.performed_on >= windowStart);
    const epOffers = occOffers.filter((o) => o.offered_on >= windowStart);
    const declined = epOffers.filter((o) => o.response === 'declined');

    let dueOn = null;
    let dueBasis = null;
    let status;
    let blocking = false;
    let postExposure = false;
    let offerClock = false;
    let events = [];

    if (active && occ.kind === 'wish') {
      // Wunschvorsorge (§ 5a ArbMedVV) is a one-off: due at the request, done after its check.
      if (epChecks.length > 0) {
        status = 'done';
      } else {
        dueOn = occ.first_before_start ? episode.start
          : occ.first_followup_months == null ? null : addMonths(episode.start, occ.first_followup_months);
        dueBasis = dueOn == null ? null : 'start';
        status = statusFor(dueOn, today, soonLimit);
      }
    } else if (active) {
      // Offer clock (decision 2026-12-02): for kind `offer` a declined offer starts the next
      // interval like a check. A pending or accepted offer does not move the date.
      offerClock = occ.kind === 'offer';
      events = distinctEvents(epChecks, offerClock ? declined : []);
      if (events.length === 0) {
        dueOn = occ.first_before_start ? episode.start
          : occ.first_followup_months == null ? null : addMonths(episode.start, occ.first_followup_months);
        dueBasis = dueOn == null ? null : 'start';
      } else {
        const last = events.at(-1);
        let ruleDue = null;
        if (events.length === 1) {
          // AMR 2.1 Nr. 3 (2): the second Vorsorge is due at the latest n months after the start
          // of the activity. When the first event lies on or after that date, the next date
          // counts from the first event.
          if (occ.first_followup_months != null) {
            ruleDue = addMonths(episode.start, occ.first_followup_months);
            if (ruleDue <= last.date) ruleDue = addMonths(last.date, occ.first_followup_months);
          }
        } else if (occ.followup_months != null) {
          // AMR 2.1 Nr. 3 (3): every further Vorsorge at the latest 36 months after the previous one.
          ruleDue = addMonths(last.date, occ.followup_months);
        }
        ({ due: dueOn, basis: dueBasis } = withPhysician(ruleDue, 'rule', last));
      }
      status = statusFor(dueOn, today, soonLimit);
      if (occ.kind === 'mandatory') {
        blocking = status === 'overdue' || (epChecks.length === 0 && today >= episode.start);
      }
    } else if (occ.post_exposure_offer) {
      // Post-exposure phase ("nachgehende Vorsorge"). Due = the earliest of
      //   A: end + post_exposure_months (after a post-exposure event: that event + n),
      //   B: last check / declined offer + followup_months (AMR 2.1 Nr. 3 (3) counts from the
      //      previous Vorsorge), and
      //   C: the physician's next_due_on of the last check (it may only shorten).
      postExposure = true;
      offerClock = true;
      const n = occ.post_exposure_months;
      const lastEnd = episode.end;
      events = distinctEvents(epChecks, declined);
      const last = events.at(-1) ?? null;
      const lastAfterEnd = last && last.date >= lastEnd ? last : null;
      let a = null;
      if (lastAfterEnd) a = n == null ? null : addMonths(lastAfterEnd.date, n);
      else a = n == null ? lastEnd : addMonths(lastEnd, n);
      let b = null;
      if (last && occ.followup_months != null) b = addMonths(last.date, occ.followup_months);
      const ruleDue = minDate(a, b);
      const ruleBasis = ruleDue != null && ruleDue === b ? 'rule' : 'post_exposure';
      ({ due: dueOn, basis: dueBasis } = withPhysician(ruleDue, ruleBasis, last));
      status = dueOn == null ? 'ended' : statusFor(dueOn, today, soonLimit);
    } else {
      status = 'ended';
    }

    // Offer state (rule change 4): a pending or accepted offer made after the event that set
    // the current date answers that date. The duty to offer is met; the row is not overdue.
    if (offerClock && dueOn != null && lastOffer && (lastOffer.response === 'pending' || lastOffer.response === 'accepted')) {
      const anchor = events.at(-1)?.date ?? null;
      const covers = lastOffer.offered_on >= windowStart && (anchor == null || lastOffer.offered_on > anchor);
      if (covers) status = 'offered';
    }

    result.push({
      employee_id: employee.id,
      employee_name: `${employee.first_name} ${employee.last_name}`,
      personnel_no: employee.personnel_no,
      occasion_code: code,
      occasion_title: occ.title_de,
      kind: occ.kind,
      legal_ref: occ.legal_ref,
      last_check_on: lastCheck ? lastCheck.performed_on : null,
      due_on: dueOn,
      due_basis: dueBasis,
      status,
      blocking,
      offer_state: lastOffer
        ? { offer_id: lastOffer.id, offered_on: lastOffer.offered_on, response: lastOffer.response, responded_on: lastOffer.responded_on ?? null }
        : null,
      post_exposure: postExposure,
      exposure_start: firstStart,
      episode_start: episode.start,
      exposure_end: active ? null : episode.end,
    });
  }
  return result.sort(compareObligations);
}

function statusFor(dueOn, today, soonLimit) {
  if (dueOn == null) return 'ok';
  if (dueOn < today) return 'overdue';
  if (dueOn <= soonLimit) return 'due_soon';
  return 'ok';
}

export function compareObligations(a, b) {
  if (a.due_on !== b.due_on) {
    if (a.due_on == null) return 1;
    if (b.due_on == null) return -1;
    return a.due_on < b.due_on ? -1 : 1;
  }
  return (a.employee_name + a.occasion_code).localeCompare(b.employee_name + b.occasion_code, 'de');
}

// Worst first: an offered row needs no action but is open; a done wish needs nothing.
const STATUS_RANK = { overdue: 5, due_soon: 4, offered: 3, ok: 2, done: 1, ended: 0 };

/** Summary for the employee list: earliest open due date, worst status, blocked flag. */
export function summarize(obligations) {
  let nextDue = null;
  let status = 'ok';
  let rank = -1;
  for (const o of obligations) {
    if (o.due_on != null) nextDue = minDate(nextDue, o.due_on);
    if (STATUS_RANK[o.status] > rank) {
      rank = STATUS_RANK[o.status];
      status = o.status;
    }
  }
  if (obligations.length === 0) status = 'ok';
  return { next_due_on: nextDue, status, blocked: obligations.some((o) => o.blocking) };
}
