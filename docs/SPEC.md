# Spec: Vorsorge-Kompass

- This file is the contract between the backend, the frontend, the catalog and the E2E
  tests. A change to an API shape changes this file in the same commit.

## 1. Architecture

```
browser ──► ohs-app (Node 22, Fastify, serves /api and the static frontend) ──► ohs-db (Postgres 15)
                    port 8080 in the container, localhost:8080 on the host
```

- `backend/` Node 22, ESM JavaScript (no TypeScript build), Fastify 5, `pg`. Tests with
  `node:test` against a real Postgres.
- `frontend/` static files (HTML, CSS, ES modules, no build step, no framework). Served
  by the backend from `/`. UI language German. Identifiers in English.
- `catalog/occasions.json` the rule data (section 4). Loaded into the database at start
  (upsert by `code` + `catalog_version`).
- `e2e/` Playwright tests that run in a container against the running stack.
- `Containerfile`, `compose.yaml`; helper scripts in `scripts/`.
- Migrations: plain SQL files `backend/migrations/NNN_name.sql`, run at start in order,
  recorded in table `schema_migrations`.

Environment of `ohs-app`: `DATABASE_URL`, `PORT` (8080), `SESSION_SECRET`,
`SEED_DEMO` (`true` loads demo users and fictional employees once), `TZ=Europe/Berlin`,
`APP_NOW` (optional ISO date; fixes "today" for tests).

## 2. Data model (Postgres)

All ids are `uuid` (`gen_random_uuid()`). All tables have `created_at timestamptz`.

| Table | Columns | Notes |
|---|---|---|
| `users` | id, username unique, display_name, role (`admin`,`hr`,`physician`,`auditor`), password_hash (scrypt), active | |
| `sessions` | id, user_id, expires_at | cookie `ohs_session`, httpOnly, SameSite=Strict, 8 h |
| `occasions` | id, code, catalog_version, title_de, kind (`mandatory`,`offer`,`wish`), legal_ref, first_before_start bool, first_followup_months int, followup_months int, post_exposure_offer bool, post_exposure_months int null, retention_years int, source text, active | unique (code, catalog_version); immutable (no UPDATE, no DELETE) |
| `employees` | id, personnel_no unique, first_name, last_name, birth_date null, department, entry_date, exit_date null, legal_hold bool default false | |
| `exposures` | id, employee_id, occasion_id, start_date, end_date null, note, supersedes_id null, correction_reason null, ended_by_exit bool | an activity of the employee that triggers one occasion. A correction is a new row with `supersedes_id` and `correction_reason`. `ended_by_exit`: the exit set `end_date` |
| `offers` | id, employee_id, occasion_id, offered_on date, response (`pending`,`accepted`,`declined`), responded_on null, supersedes_id null, correction_reason null | for kind `offer` and post-exposure offers. A corrected response is a new row with `supersedes_id` and `correction_reason` |
| `check_voids`, `offer_voids`, `exposure_voids` | id, check_id / offer_id / exposure_id (unique), reason, voided_by | one void row per voided row; append-only |
| `checks` | id, employee_id, occasion_id, performed_on date, physician_name, certificate_issued bool, next_due_on date null, supersedes_id null, correction_reason null, recorded_by | "Vorsorgebescheinigung"; no findings field, ever |
| `audit_log` | seq bigserial, at timestamptz, actor_id, action, entity, entity_id, payload jsonb, prev_hash, hash | append-only |
| `settings` | key, value jsonb | `default_retention_years` = 15 |

**Append-only.** Triggers raise an exception on UPDATE and DELETE for `checks`, `offers`
history rows, the three void tables, `occasions` and `audit_log`. Exception: the retention purge (section 6) runs as a function
`purge_expired(now)` that sets a session variable `ohs.purge = on` that the trigger checks.
Offer responses are a new row in `offers` (same occasion, `response` set), not an update;
the latest row per (employee, occasion, offered_on) counts.

**Corrections and voids (version 0.5).** A correction or a void never changes the old
row. Effective rows, which the planning engine gets (`loadPlanningData`):

- exposures: not voided, not superseded by a correction;
- checks: not voided, and not superseded by a voided check (a void of the newest check of a
  correction chain removes the whole chain); superseded checks are passed, the engine
  skips them;
- offers: not voided.

Only the newest row of a chain can be corrected or voided (409 otherwise). A void of a
pending offer row voids every row of that offer; a void of an answer row voids the answer
and the answers it corrects, so the offer is pending again. A second valid check for the
same employee, occasion and `performed_on` gives 409 (`check_exists`).

**Exit and re-hire.** The exit ends every open exposure (`ended_by_exit = true`). A
changed exit date moves the end of these exposures; a removed exit date reopens them. An
exit before the start of an open exposure gives 409 (`exposure_after_exit`). A change or
removal of an existing exit date needs a `reason`. Re-hire keeps the record: it clears
`exit_date`, sets `entry_date` to the re-hire date, and the exposures of the first
employment stay ended (`ended_by_exit = false`).

**Guarded master data.** On `employees`, a trigger allows UPDATE only of `department`,
`exit_date` and `legal_hold`; `personnel_no`, `first_name`, `last_name`, `birth_date` and
`entry_date` only when the transaction sets `ohs.correction = on` (master-data
correction and re-hire). On `exposures`, it allows UPDATE only of `end_date` and
`ended_by_exit`. DELETE
on both tables is possible only inside the purge (`ohs.purge = on`). TRUNCATE is refused on
all five tables. The `ohs.purge` flag guards against mistakes. It does not stop a database
owner, who can set the flag or disable a trigger. The data cross-check below finds such a
change.

**Hash chain.** `hash = sha256(prev_hash || canonical_json({seq, at, actor_id, action,
entity, entity_id, payload}))`, `prev_hash` of the first row = 64 zeros. Canonical JSON:
keys sorted, no spaces. Every write in the API writes its audit row in the same
transaction.

**Verification.** `GET /api/audit/verify` does two checks on one snapshot
(REPEATABLE READ):

1. Chain: it recomputes every hash. `first_bad_seq` is the first row that does not match.
2. Data: it replays the audit payloads in `seq` order into the expected rows and compares
   them with the current rows of `employees`, `exposures`, `offers`, `checks`,
   `check_voids`, `offer_voids`, `exposure_voids` and `occasions`.
   Compared fields: for employees `personnel_no`, `department`, `entry_date`,
   `exit_date`, `legal_hold`; for the other tables every stored field except `id`
   and `created_at` (the occasion by `occasion_id`; audit rows written before 2026-12-02
   by `occasion_code`; `recorded_by` and `voided_by` against the `actor_id` of the audit
   row). Occasions: the rule fields come from `catalog.load` (payload `items`). A database
   loaded before 0.5 gets one `catalog.baseline` audit row with all occasion rows at the
   first start after the upgrade; later rows without an audit row are mismatches.
   A mismatch is `fields_differ` (with `fields`), `no_audit_row` (a row that no audit row
   wrote) or `row_missing` (the log has the row, the table does not). Rows that a
   `retention.purge` audit row removed are no mismatch.

**Catalogue versions are immutable.** At start, an occasion in the file whose
(code, catalog_version) is already loaded with other values stops the start with an
error. A changed rule needs a new `catalog_version`.

`ok` is true only when both checks pass. Limit: first name, last name and birth date never
go into the audit log (pseudonymised audit), so the data check does not cover them.
`created_at` is not covered either.

## 3. Rules (planning engine)

Pure function `computeObligations(employee, exposures, occasions, checks, offers, today)`
in `backend/src/rules.js`, no database access, fully unit tested. The caller passes
effective rows only: no voided rows, no exposure rows superseded by a correction. The
engine ignores checks that a later check supersedes.

**Episodes (version 0.5).** The exposure rows of one occasion code merge into episodes.
A row continues an episode when it starts on or before the day after the episode end; a
row ends at the earlier of its `end_date` and the employee's exit date. A longer gap
(pause, exit, re-hire) starts a new episode. The current episode is the earliest one that
has not ended (it can start in the future), else the last one. A check or offer counts for
the episode only when its date is on or after episode start − 3 months (AMR 2.1 Nr. 3 (1),
first Vorsorge within 3 months before the activity). So after a gap the first-Vorsorge rule
applies again. The occasion of the latest row that has started carries the rules.

**Events.** Checks of the episode, and for kind `offer` and in the post-exposure phase also
declined offers, count as events, **one per distinct date** (two rows on one day are one
Vorsorge). The physician date of a date is the shortest `next_due_on` of its checks.

For each (employee, occasion) with an exposure:

| Field | Rule |
|---|---|
| `last_check_on` | latest `performed_on` of a non-superseded check for that occasion (all episodes) |
| `due_on` | no event yet: `first_before_start` → episode start; else episode start + `first_followup_months`. One event: episode start + `first_followup_months` (AMR 2.1 Nr. 3 (2), see below); when the event lies on or after that date, event + `first_followup_months`. Two or more events: last event + `followup_months` (AMR 2.1 Nr. 3 (3)). Then the physician date of the last event, if it is a check, applies only when it is **earlier**: `due_on = min(rule date, next_due_on)` |
| `due_basis` | which rule set `due_on`: `start` (first Vorsorge), `rule` (AMR interval), `physician` (shorter `next_due_on`), `post_exposure` (end of exposure + `post_exposure_months`). `null` when `due_on` is null |
| `status` | `overdue` (due_on < today), `due_soon` (due_on ≤ today + 60 days), `ok`, `offered`, `done`, `ended` (exposure ended and no post-exposure offer open). Order for the employee summary, worst first: overdue, due_soon, offered, ok, done, ended |
| `offered` | kind `offer` (active episode) or post-exposure: the latest offer is `pending` or `accepted`, lies in the episode window and is later than the last event. It answers the current due date: the duty to offer is met. Not overdue, not in `counts.overdue`. A declined offer is an event and starts the next interval instead |
| `done` | kind `wish` after a check in the episode. A Wunschvorsorge (§ 5a ArbMedVV) is a one-off: `due_on` and `due_basis` null. Before the check: due at the episode start (the request date). A new request after a gap is a new episode and is due again |
| `blocking` | kind `mandatory`, active episode, and status `overdue`, or no check in the episode and today ≥ episode start. A blocked employee **must not do the activity** (§ 4 (2) ArbMedVV) |
| `offer_state` | the latest offer and response; a declined offer does not end the duty to offer again at `due_on` |
| `post_exposure` | true when no episode is active and the occasion has `post_exposure_offer` |
| `exposure_start` | first start of any exposure row of the occasion (unchanged) |
| `episode_start` | start of the current episode (new in 0.5) |
| `exposure_end` | end of the current episode when it has ended, else null |
| offer clock (decision 2026-12-02) | kind `offer` and post-exposure: a declined offer starts the next interval like a check. The duty is to offer again after the interval |
| post-exposure date (decision 2026-12-02, 0.5) | due = the **earliest** of A: episode end + `post_exposure_months` (after an event on or after the end: that event + `post_exposure_months`), B: last event + `followup_months` (AMR 2.1 counts from the previous Vorsorge), C: the physician date of the last check. `due_basis` is `post_exposure` for A, `rule` for B, `physician` for C |

**Maximum intervals.** AMR 2.1 Nr. 3 (4): "Die in Absatz 1 bis 3 festgelegten Fristen sind
Maximalfristen, d. h. diese Fristen dürfen nicht überschritten werden. Zulässig sind allein
kürzere Fristen." So a physician date later than the rule date has no effect on `due_on`.
The certificate keeps the physician's date as entered.

**Second Vorsorge (verified 2026-12-04).** AMR 2.1 Nr. 3 (2) counts from the start of the
activity, not from the first Vorsorge: "Die zweite Vorsorge muss a) [...] spätestens sechs
Monate, b) [...] spätestens 24 Monate, c) bei allen nicht in Buchstabe a oder b genannten
Vorsorgeanlässen spätestens zwölf Monate nach Aufnahme der Tätigkeit veranlasst bzw.
angeboten werden." Source: AMR 2.1, Ausgabe Juli 2016, last amended GMBl Nr. 20 of
18 July 2025, text on https://vorschriften.bgn-branchenwissen.de/daten/tr/amr2_1/3.htm
(compliance.md S3). Nr. 3 (3) counts every further Vorsorge, also nachgehende, from the
previous one: "Jede weitere Vorsorge einschließlich nachgehender Vorsorge muss spätestens
36 Monate nach der vorangegangen Vorsorge veranlasst bzw. angeboten werden." Product
decision for a first Vorsorge on or after the second date: the next date counts from that
Vorsorge (else the employee would be overdue on the day of the check).

Several occasions with one employee: each occasion has its own row. The UI may group them.
The shortest interval wins only when the catalog says so (AMR 2.1 holistic approach is
the physician's decision; the app shows the earliest date per employee as "next date").

## 4. Catalog `catalog/occasions.json`

```json
{ "catalog_version": "2026-12-02",
  "sources": [{"id": "arbmedvv", "title": "...", "url": "..."}],
  "occasions": [ { "code": "noise-85", "title_de": "Lärm ≥ 85 dB(A)", "kind": "mandatory",
    "legal_ref": "ArbMedVV Anhang Teil 3 Abs. 1 Nr. 3", "first_before_start": true,
    "first_followup_months": 12, "followup_months": 36, "post_exposure_offer": false,
    "post_exposure_months": null, "retention_years": 15, "source": "arbmedvv; amr-2-1" } ] }
```

Codes are lowercase English kebab case. At least 15 occasions across mandatory, offer and
wish, including display work (offer), noise 80/85, respiratory protection gr. 2/3,
wet work > 4 h, driving/tropics where in law, carcinogenic substances (retention 40,
post-exposure offer), infection risk (biological agents), night work is not ArbMedVV
(leave out). Each entry names its source. Intervals that the law leaves to the physician
use the AMR 2.1 defaults (first follow-up 12 months, then 36) and say so in `source`.
`first_followup_months` is the maximum time from the **start of the activity** to the second
Vorsorge (AMR 2.1 Nr. 3 (2)), not from the first Vorsorge. For kind `wish` the engine
ignores the intervals (one-off, see §3). `catalog/check.mjs` mirrors the §3 due rule for
its demo scenario checks.

## 5. API (JSON, prefix `/api`)

Errors: `{ "error": "<code>", "message": "<German text>" }` with 400, 401, 403, 404, 409.
All list endpoints return `{ "items": [...] }`.

| Method, path | Roles | Body / query | Response |
|---|---|---|---|
| POST `/api/login` | all | `{username, password}` | `{user:{id,username,display_name,role}}` + cookie |
| POST `/api/logout` | any | | 204 |
| GET `/api/me` | any | | `{user}` |
| GET `/api/health` | none | | `{ok:true, db:true}` |
| GET `/api/dashboard` | hr, physician, auditor, admin | | `{counts:{employees, overdue, due_soon, blocked, offers_pending}, overdue:[obligation], due_soon:[obligation], offered:[obligation], blocked:[{employee, occasions:[...]}]}`. `offered` is not in `overdue`. `offers_pending` = number of (employee, occasion) pairs with status `offered` or a pending offer (each pair once) |
| GET `/api/occasions` | any | | `{items:[occasion]}` |
| GET `/api/employees` | any | `?q=` | `{items:[employee + {next_due_on, status, blocked}]}` |
| POST `/api/employees` | hr, admin | `{personnel_no, first_name, last_name, birth_date?, department, entry_date}` | 201 employee |
| GET `/api/employees/:id` | any | | `{employee, exposures, obligations, checks, offers}`; all rows, also superseded and voided ones. Rows carry `superseded_by`, `voided`, `void_reason`, `voided_at`; offers also `latest` (newest valid row of its offer); exposures also `ended_by_exit` |
| PATCH `/api/employees/:id` | hr, admin | `{department?, exit_date?, reason?}` (`reason` required to change or remove an existing exit date) | employee (audit logs old and new). Exposures ended by the exit follow the new exit date or open again |
| POST `/api/employees/:id/correct` | hr, admin | `{personnel_no?, first_name?, last_name?, birth_date?, entry_date?, reason}` (at least one field) | employee. Audit `employee.correct` with `changed_fields`; old and new values only for `personnel_no` and `entry_date` |
| POST `/api/employees/:id/rehire` | hr, admin | `{rehire_date, reason?, exposures?:[{occasion_code, start_date, note?}]}` | `{employee, exposures}` (409 `not_exited` without exit; 400 if not after the exit) |
| POST `/api/employees/:id/exposures` | hr, admin | `{occasion_code, start_date, note?}` | 201 exposure |
| POST `/api/exposures/:id/end` | hr, admin | `{end_date}` | exposure |
| POST `/api/exposures/:id/correct` | hr, admin | `{occasion_code, start_date, end_date?, note?, correction_reason}` | 201 new exposure with `supersedes_id` |
| POST `/api/exposures/:id/reopen` | hr, admin | `{reason}` | exposure with `end_date` null (409 `exposure_open`, `employee_exited`, `exposure_exists`) |
| POST `/api/exposures/:id/void` | hr, admin | `{reason}` | 201 void row |
| POST `/api/employees/:id/offers` | hr, admin | `{occasion_code, offered_on}` | 201 offer (`offered_on` in the future → 400 `offered_in_future`) |
| POST `/api/offers/:id/response` | hr, physician, admin | `{response:"accepted"\|"declined", responded_on}` | 201 offer row (`responded_on` in the future → 400 `responded_in_future`; voided offer → 409 `offer_voided`) |
| POST `/api/offers/:id/correct` | hr, physician, admin | `{response:"accepted"\|"declined", responded_on, correction_reason}` | 201 new offer row with `supersedes_id`; `:id` must be the newest answered row |
| POST `/api/offers/:id/void` | hr, admin | `{reason}` | 201 `{voided_offer_ids, voids}`; `:id` must be the newest valid row of its offer |
| POST `/api/employees/:id/checks` | physician | `{occasion_code, performed_on, physician_name, certificate_issued, next_due_on?}` | 201 check (409 `check_exists` for a second valid check on that day) |
| POST `/api/checks/:id/correct` | physician | same fields + `correction_reason` (required) | 201 new check with `supersedes_id` (409 `check_superseded`, `check_voided`) |
| POST `/api/checks/:id/void` | physician | `{reason}` | 201 void row `{id, check_id, reason, voided_by, created_at}` (409 `check_superseded`, `check_voided`) |
| GET `/api/plan` | any | `?from=&to=` (default today .. +365 d) | `{items:[obligation]}` sorted by due_on |
| GET `/api/employees/:id/record` | hr, auditor, admin | `?format=json\|html` | Vorsorgekartei: employee, all checks (with superseded and voided), offers, exposures, audit rows of this employee (also rows whose payload names the `employee_id`, e.g. voids), `retention_until`; html = printable page |
| GET `/api/audit` | auditor, admin | `?entity_id=&limit=` | `{items:[audit row]}` |
| GET `/api/audit/verify` | auditor, admin | | `{ok, rows, first_bad_seq:null\|n, data_ok, mismatch_count, mismatches:[{entity, entity_id, reason, fields?}]}` (max 50 mismatches; `ok` = chain and data pass; section 2) |
| GET `/api/retention` | admin, auditor | | `{items:[{employee_id, name, retention_until, legal_hold, expired}]}` |
| POST `/api/employees/:id/legal-hold` | admin | `{legal_hold:bool, reason}` | employee |
| POST `/api/retention/purge` | admin | `{dry_run:bool}` | `{purged:[employee_id], kept_under_hold:[...]}` |
| GET `/api/users`, POST `/api/users` | admin | `{username, display_name, role, password}` | user |

`obligation` = `{employee_id, employee_name, personnel_no, occasion_code, occasion_title,
kind, legal_ref, last_check_on, due_on, due_basis, status, blocking, offer_state, ...}`
(§3 lists all fields).

Write rules: a role that is not listed gets 403. Dates are `YYYY-MM-DD`. `performed_on`,
`offered_on` and `responded_on` in the future → 400. A check for an occasion without
exposure → 409. Every correction and void needs a reason (400 without) and writes one
audit row per changed or new row: `check.void`, `offer.correct`, `offer.void`,
`exposure.correct`, `exposure.reopen`, `exposure.void`, `exposure.episode_closed`,
`employee.correct`, `employee.rehire`. Reasons are free text that stays in the audit log;
the UI asks for no names and no health data.

## 6. Retention

`retention_until` per employee = max(exit_date ?? today-not-applicable, last check,
last offer) + max(retention_years of the employee's occasions, default setting). An
employee without exit date is never expired. `purge` deletes employee, exposures,
offers, checks and their void rows of expired employees without legal hold, and writes one audit row
`retention.purge` with personnel_no and counts (no names). For each expired employee
under legal hold, a real purge (not a dry run) writes one audit row
`retention.purge_skipped_hold` with personnel_no and retention_until (no names). The
audit log itself is never purged.

## 7. Frontend

Pages (hash router): `#/login`, `#/` dashboard (tiles: overdue, due soon, blocked,
pending offers; tables), `#/employees` (search, list with status badge, "neu"),
`#/employees/:id` (master data with "Stammdaten korrigieren" and, after an exit,
"Wiedereinstellung"; exposures with "Tätigkeit beenden", "Wieder aufnehmen",
"Korrigieren", "Stornieren"; obligations with status, due basis hint and block banner;
offers with responses, "Antwort korrigieren" and "Stornieren"; checks with "Korrigieren"
and "Stornieren"; button "Vorsorgekartei drucken"). Every correction and void opens a
dialog with a required reason. Superseded and voided rows stay visible, greyed, with the
badge "ersetzt" or "storniert". `#/plan` (12-month list, filter by status/kind),
`#/audit` (table + "Kette prüfen"), `#/admin` (users, catalog read-only view, retention
and legal hold, purge dry run). Controls carry `data-testid` attributes named
`<page>-<element>` (e.g. `employee-add-exposure`). Buttons a role may not use are hidden.
Clear, calm design: light theme, one accent colour, status colours red (overdue/blocked),
amber (due soon, offered "angeboten"), green (ok, done "erledigt"). The due date shows its
basis as a small hint: "Grundlage: Regel", "Arzt", "Tätigkeitsbeginn", "nachgehend"
(`due_basis`; no hint when the field is absent). Accessible labels on all inputs.

## 8. Demo seed (`SEED_DEMO=true`)

Users (password = `demo1234!` for all, shown on the login page as demo hint):
`admin`, `hr` (Petra Personal), `doc` (Dr. Anna Arbeitsmed), `audit` (Udo Prüfer).
12 fictional employees across 4 departments with a mix: overdue mandatory, blocked new
starter, declined offer, exited employee with post-exposure offer, one exited 16 years
ago (expired, purgeable), one under legal hold.

## 9. Areas of concern

1. Interval defaults follow AMR 2.1 (2016 text plus later changes as known). Verify the
   current BAuA text before productive use.
2. Retention: § 3 (4) ArbMedVV says keep the Vorsorgekartei until the employee leaves,
   then delete it unless another rule applies. 15 years is the product owner's
   requirement and needs its own legal basis under DSGVO (see compliance.md); 40 years for carcinogens follows GefStoffV § 10a (2) Nr. 1.
3. No SSO, no encryption at rest beyond the volume; productive use needs both.
4. **Pseudonymised audit log (decision 2026-12-02).** Audit payloads name employees only by
   `employee_id` and `personnel_no`, never by name or birth date, because the audit log is
   never purged. Free-text fields (exposure `note`, legal-hold `reason`) can still carry
   a name. The UI tells users not to write names there; no technical filter yet.
