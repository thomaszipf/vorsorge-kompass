#!/usr/bin/env node
// Validates catalog/occasions.json and catalog/demo-seed.json.
// Node 22, no dependencies. Exit code 0 = valid, 1 = errors found.
// Usage: node catalog/check.mjs [occasions.json] [demo-seed.json]

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const occPath = process.argv[2] ?? join(here, 'occasions.json');
const seedPath = process.argv[3] ?? join(here, 'demo-seed.json');

const errors = [];
const warnings = [];
const err = (where, msg) => errors.push(`${where}: ${msg}`);
const warn = (where, msg) => warnings.push(`${where}: ${msg}`);

function load(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    err(path, `cannot read or parse: ${e.message}`);
    return null;
  }
}

const isInt = (v) => Number.isInteger(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const isBool = (v) => typeof v === 'boolean';
const isIsoDate = (v) =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) &&
  new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const KINDS = new Set(['mandatory', 'offer', 'wish']);
const MAX_OFFSET = 50 * 366; // 50 years in days

// Calendar-month arithmetic on day offsets (31 Jan + 1 month = end of Feb).
const REF = Date.UTC(2026, 0, 31);
const DAY = 86400000;
function addMonthsToOffset(offset, months) {
  const d = new Date(REF + offset * DAY);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + months, day = d.getUTCDate();
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Math.round((Date.UTC(y, m, Math.min(day, last)) - REF) / DAY);
}
// Mirror of the active path in backend/src/rules.js for one exposure (spec section 3):
// checks from 3 months before the start count, one per distinct day; the second date counts
// from the start (AMR 2.1 Nr. 3 (2)); the physician date may only shorten.
function dueOffset(o, x, checks) {
  const windowStart = addMonthsToOffset(x.start_offset_days, -3);
  const byDay = new Map();
  for (const c of checks) {
    if (c.performed_offset_days < windowStart) continue;
    const prev = byDay.get(c.performed_offset_days);
    const doc = c.next_due_offset_days;
    byDay.set(c.performed_offset_days, prev === undefined ? doc : prev === null ? doc : doc === null ? prev : Math.min(prev, doc));
  }
  const days = [...byDay.keys()].sort((a, b) => a - b);
  if (days.length === 0) return o.first_before_start ? x.start_offset_days : addMonthsToOffset(x.start_offset_days, o.first_followup_months);
  const last = days.at(-1);
  let rule;
  if (days.length === 1) {
    rule = addMonthsToOffset(x.start_offset_days, o.first_followup_months);
    if (rule <= last) rule = addMonthsToOffset(last, o.first_followup_months);
  } else rule = addMonthsToOffset(last, o.followup_months);
  const doc = byDay.get(last);
  return doc !== null && doc <= rule ? doc : rule;
}

function checkKeys(where, obj, required, optional = []) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    err(where, 'must be an object');
    return false;
  }
  for (const k of required) if (!(k in obj)) err(where, `missing field "${k}"`);
  const allowed = new Set([...required, ...optional]);
  for (const k of Object.keys(obj)) if (!allowed.has(k)) err(where, `unknown field "${k}" (no free-form or findings fields allowed)`);
  return true;
}

// ---------- occasions.json ----------
const cat = load(occPath);
const occByCode = new Map();

if (cat) {
  checkKeys('occasions.json', cat, ['catalog_version', 'sources', 'occasions'], ['legal_status', 'source_format']);
  if (!isIsoDate(cat.catalog_version)) err('catalog_version', 'must be YYYY-MM-DD');

  const sourceIds = new Set();
  const usedSources = new Set();
  if (!Array.isArray(cat.sources) || cat.sources.length === 0) err('sources', 'must be a non-empty array');
  for (const [i, s] of (cat.sources ?? []).entries()) {
    const w = `sources[${i}]`;
    if (!checkKeys(w, s, ['id', 'title', 'url'], ['accessed'])) continue;
    if (!isStr(s.id) || !KEBAB.test(s.id)) err(w, `id "${s.id}" must be kebab-case`);
    if (sourceIds.has(s.id)) err(w, `duplicate source id "${s.id}"`);
    sourceIds.add(s.id);
    if (!isStr(s.title)) err(w, 'title is empty');
    if (!isStr(s.url) || !(/^https:\/\/\S+$/.test(s.url) || /^[\w./-]+\.md$/.test(s.url)))
      err(w, `url "${s.url}" must be https:// or a repository-relative .md path`);
    if ('accessed' in s && !isIsoDate(s.accessed)) err(w, 'accessed must be YYYY-MM-DD');
  }

  if (!Array.isArray(cat.occasions)) err('occasions', 'must be an array');
  const fields = ['code', 'title_de', 'kind', 'legal_ref', 'first_before_start', 'first_followup_months',
    'followup_months', 'post_exposure_offer', 'post_exposure_months', 'retention_years', 'source'];
  for (const [i, o] of (cat.occasions ?? []).entries()) {
    const w = `occasions[${i}]${o?.code ? ` (${o.code})` : ''}`;
    if (!checkKeys(w, o, fields)) continue;
    if (!isStr(o.code) || !KEBAB.test(o.code)) err(w, 'code must be lowercase kebab-case');
    if (occByCode.has(o.code)) err(w, `duplicate code "${o.code}"`);
    occByCode.set(o.code, o);
    if (!isStr(o.title_de)) err(w, 'title_de is empty');
    if (!KINDS.has(o.kind)) err(w, `kind "${o.kind}" not in mandatory|offer|wish`);
    if (!isStr(o.legal_ref) || !/(ArbMedVV|GefStoffV)/.test(o.legal_ref)) err(w, 'legal_ref must name ArbMedVV or GefStoffV');
    if (!isBool(o.first_before_start)) err(w, 'first_before_start must be boolean');
    if (o.kind === 'mandatory' && o.first_before_start !== true)
      err(w, 'mandatory occasions must be due before start (§ 4 (1) ArbMedVV)');
    for (const f of ['first_followup_months', 'followup_months']) {
      // AMR 2.1 Nr. 3 (4): these are maximum intervals; the longest allowed value is 36 months.
      if (!isInt(o[f]) || o[f] < 1 || o[f] > 36) err(w, `${f} must be an integer 1..36 (AMR 2.1 maximum)`);
    }
    if (!isBool(o.post_exposure_offer)) err(w, 'post_exposure_offer must be boolean');
    if (o.post_exposure_offer === true) {
      if (!isInt(o.post_exposure_months) || o.post_exposure_months < 1 || o.post_exposure_months > 36)
        err(w, 'post_exposure_months must be 1..36 when post_exposure_offer is true');
    } else if (o.post_exposure_months !== null) err(w, 'post_exposure_months must be null when post_exposure_offer is false');
    if (!isInt(o.retention_years) || o.retention_years < 15 || o.retention_years > 100)
      err(w, 'retention_years must be an integer >= 15 (product default)');
    if (/carcinogen/.test(o.code ?? '') && o.retention_years !== 40)
      err(w, 'carcinogen occasions need retention_years 40 (GefStoffV § 10a (2) Nr. 1)');
    if (/carcinogen/.test(o.code ?? '') && o.post_exposure_offer !== true)
      err(w, 'carcinogen occasions need a post-exposure offer (ArbMedVV Anhang Teil 1 (3) Nr. 1)');
    if (!isStr(o.source)) err(w, 'source is empty');
    else {
      for (const part of o.source.split(';').map((p) => p.trim()).filter(Boolean)) {
        const id = part.split(/\s+/)[0];
        if (!sourceIds.has(id)) err(w, `source item "${part.slice(0, 40)}..." does not start with a known source id`);
        else usedSources.add(id);
      }
      if (!/amr-2-1/.test(o.source)) err(w, 'source must name amr-2-1 for the interval');
    }
  }

  // Coverage required by spec section 4 and the domain brief.
  const occ = cat.occasions ?? [];
  if (occ.length < 15) err('occasions', `needs at least 15 occasions, has ${occ.length}`);
  for (const k of KINDS) if (!occ.some((o) => o.kind === k)) err('occasions', `no occasion of kind "${k}"`);
  const required = {
    'display-work': 'offer', 'noise-85': 'mandatory', 'noise-80': 'offer',
    'respiratory-protection-group-2-3': 'mandatory', 'respiratory-protection-group-1': 'offer',
    'wet-work-4h': 'mandatory', 'wet-work-2h': 'offer', 'carcinogen-listed-substance': 'mandatory',
    'carcinogen-other-substance': 'offer', 'bio-healthcare-hbv-hcv': 'mandatory', 'tropics-stay': 'mandatory',
    'wish-generic': 'wish',
  };
  for (const [code, kind] of Object.entries(required)) {
    const o = occByCode.get(code);
    if (!o) err('occasions', `required occasion "${code}" missing`);
    else if (o.kind !== kind) err(`occasions (${code})`, `kind must be "${kind}"`);
  }
  for (const id of sourceIds) if (!usedSources.has(id)) warn('sources', `source "${id}" is not used by any occasion`);
}

// ---------- demo-seed.json ----------
const seed = load(seedPath);
const offsetOk = (v) => isInt(v) && Math.abs(v) <= MAX_OFFSET;

if (seed) {
  checkKeys('demo-seed.json', seed, ['employees'], ['note']);
  const emps = Array.isArray(seed.employees) ? seed.employees : (err('employees', 'must be an array'), []);
  const pnos = new Set();
  const departments = new Set();
  for (const [i, e] of emps.entries()) {
    const w = `employees[${i}]${e?.personnel_no ? ` (${e.personnel_no})` : ''}`;
    if (!checkKeys(w, e, ['personnel_no', 'first_name', 'last_name', 'birth_date', 'department', 'entry_offset_days',
      'exit_offset_days', 'legal_hold', 'exposures', 'offers', 'checks'])) continue;
    if (!isStr(e.personnel_no) || !/^P-\d{4}$/.test(e.personnel_no)) err(w, 'personnel_no must match P-NNNN');
    if (pnos.has(e.personnel_no)) err(w, 'duplicate personnel_no');
    pnos.add(e.personnel_no);
    if (!isStr(e.first_name) || !isStr(e.last_name)) err(w, 'first_name and last_name required');
    if (e.birth_date !== null && !isIsoDate(e.birth_date)) err(w, 'birth_date must be YYYY-MM-DD or null');
    if (!isStr(e.department)) err(w, 'department required');
    departments.add(e.department);
    if (!offsetOk(e.entry_offset_days)) err(w, 'entry_offset_days must be an integer within 50 years');
    if (e.exit_offset_days !== null) {
      if (!offsetOk(e.exit_offset_days)) err(w, 'exit_offset_days must be an integer or null');
      else if (e.exit_offset_days < e.entry_offset_days) err(w, 'exit before entry');
      else if (e.exit_offset_days > 0) err(w, 'exit_offset_days must not be in the future');
    }
    if (!isBool(e.legal_hold)) err(w, 'legal_hold must be boolean');

    const expByCode = new Map();
    for (const [j, x] of (e.exposures ?? []).entries()) {
      const wx = `${w}.exposures[${j}]`;
      if (!checkKeys(wx, x, ['occasion_code', 'start_offset_days', 'end_offset_days', 'note'])) continue;
      if (!occByCode.has(x.occasion_code)) err(wx, `unknown occasion_code "${x.occasion_code}"`);
      if (expByCode.has(x.occasion_code)) err(wx, 'two exposures with the same occasion (not supported by the demo)');
      expByCode.set(x.occasion_code, x);
      if (!offsetOk(x.start_offset_days)) err(wx, 'start_offset_days invalid');
      else if (x.start_offset_days < e.entry_offset_days) err(wx, 'exposure starts before entry');
      if (x.end_offset_days !== null) {
        if (!offsetOk(x.end_offset_days) || x.end_offset_days < x.start_offset_days) err(wx, 'end_offset_days invalid or before start');
        if (e.exit_offset_days !== null && x.end_offset_days > e.exit_offset_days) err(wx, 'exposure ends after exit');
      } else if (e.exit_offset_days !== null) err(wx, 'exited employee has an open exposure');
      if (typeof x.note !== 'string') err(wx, 'note must be a string');
    }

    for (const [j, f] of (e.offers ?? []).entries()) {
      const wf = `${w}.offers[${j}]`;
      if (!checkKeys(wf, f, ['occasion_code', 'offered_offset_days', 'response', 'responded_offset_days'])) continue;
      const o = occByCode.get(f.occasion_code);
      if (!o) err(wf, `unknown occasion_code "${f.occasion_code}"`);
      else if (o.kind === 'mandatory' && !o.post_exposure_offer) err(wf, 'offer rows need kind offer/wish or a post-exposure occasion');
      const x = expByCode.get(f.occasion_code);
      if (!x) err(wf, 'offer without an exposure for this occasion');
      if (!offsetOk(f.offered_offset_days) || f.offered_offset_days > 0) err(wf, 'offered_offset_days must be <= 0');
      else if (x && f.offered_offset_days < x.start_offset_days - 92) err(wf, 'offer more than 3 months before exposure start (AMR 2.1 Nr. 3 (1))');
      if (!['pending', 'accepted', 'declined'].includes(f.response)) err(wf, `response "${f.response}" invalid`);
      if (f.response === 'pending') {
        if (f.responded_offset_days !== null) err(wf, 'pending offer must have responded_offset_days null');
      } else if (!offsetOk(f.responded_offset_days) || f.responded_offset_days < f.offered_offset_days || f.responded_offset_days > 0)
        err(wf, 'responded_offset_days must be between offered day and today');
    }

    for (const [j, c] of (e.checks ?? []).entries()) {
      const wc = `${w}.checks[${j}]`;
      if (!checkKeys(wc, c, ['occasion_code', 'performed_offset_days', 'physician_name', 'certificate_issued', 'next_due_offset_days'])) continue;
      if (!occByCode.has(c.occasion_code)) err(wc, `unknown occasion_code "${c.occasion_code}"`);
      const x = expByCode.get(c.occasion_code);
      if (!x) err(wc, 'check without an exposure for this occasion (API answers 409)');
      if (!offsetOk(c.performed_offset_days) || c.performed_offset_days > 0) err(wc, 'performed_offset_days must be <= 0 (no future checks)');
      else if (x && c.performed_offset_days < x.start_offset_days - 92) err(wc, 'check more than 3 months before exposure start (AMR 2.1 Nr. 3 (1))');
      if (!isStr(c.physician_name)) err(wc, 'physician_name required');
      if (!isBool(c.certificate_issued)) err(wc, 'certificate_issued must be boolean');
      if (c.next_due_offset_days !== null && (!offsetOk(c.next_due_offset_days) || c.next_due_offset_days <= c.performed_offset_days))
        err(wc, 'next_due_offset_days must be after performed_offset_days');
    }
  }

  // Scenario coverage that the demo and the E2E journeys rely on (catalog/README.md).
  if (emps.length !== 12) err('employees', `expected 12 employees, found ${emps.length}`);
  if (departments.size !== 4) err('employees', `expected 4 departments, found ${departments.size}: ${[...departments].join(', ')}`);
  const has = (label, pred) => { if (!emps.some(pred)) err('scenarios', `no employee for scenario "${label}"`); };
  const kindOf = (code) => occByCode.get(code)?.kind;
  has('new starter with mandatory exposure and no check', (e) =>
    e.entry_offset_days >= -14 && e.entry_offset_days <= 0 && e.checks.length === 0 && e.exposures.some((x) => kindOf(x.occasion_code) === 'mandatory'));
  has('declined display-work offer', (e) => e.offers.some((f) => f.occasion_code === 'display-work' && f.response === 'declined'));
  has('exited about 2 years ago with carcinogen exposure', (e) =>
    e.exit_offset_days !== null && e.exit_offset_days <= -700 && e.exit_offset_days >= -800 &&
    e.exposures.some((x) => occByCode.get(x.occasion_code)?.post_exposure_offer && occByCode.get(x.occasion_code)?.retention_years === 40));
  has('exited 16+ years ago, 15-year occasions only, no hold', (e) =>
    !e.legal_hold && e.exit_offset_days !== null && e.exit_offset_days <= -16 * 365 &&
    e.exposures.every((x) => occByCode.get(x.occasion_code)?.retention_years === 15) &&
    [...e.checks.map((c) => c.performed_offset_days), ...e.offers.map((f) => f.responded_offset_days ?? f.offered_offset_days)].every((d) => d <= -16 * 365));
  has('legal hold and expired by date', (e) => e.legal_hold && e.exit_offset_days !== null && e.exit_offset_days <= -16 * 365);
  has('several occasions', (e) => e.exposures.length >= 3);
  // Due date per spec section 3, on calendar months from a fixed reference day.
  const overdueMandatory = emps.filter((e) => e.exposures.some((x) => {
    const o = occByCode.get(x.occasion_code);
    if (!o || o.kind !== 'mandatory' || x.end_offset_days !== null) return false;
    const due = dueOffset(o, x, e.checks.filter((c) => c.occasion_code === x.occasion_code));
    return due !== null && due < 0;
  }));
  if (overdueMandatory.length < 2) err('scenarios', 'needs at least two employees with an overdue mandatory check');
  for (const e of emps) for (const c of e.checks) if (c.physician_name !== 'Dr. Anna Arbeitsmed') warn(e.personnel_no, `physician "${c.physician_name}" is not the demo physician`);
}

for (const w of warnings) console.warn(`WARN  ${w}`);
for (const e of errors) console.error(`ERROR ${e}`);
if (errors.length) {
  console.error(`\ncatalog check FAILED: ${errors.length} error(s), ${warnings.length} warning(s)`);
  process.exit(1);
}
console.log(`catalog check OK: ${occByCode.size} occasions (${[...KINDS].map((k) => `${k} ${[...occByCode.values()].filter((o) => o.kind === k).length}`).join(', ')}), ` +
  `${seed?.employees?.length ?? 0} demo employees, ${warnings.length} warning(s)`);
