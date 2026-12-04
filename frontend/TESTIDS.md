# data-testid reference (frontend)

For the E2E tests. Select with `[data-testid="…"]` (Playwright: `page.getByTestId('…')`).
`<code>` = occasion code (e.g. `noise-85`), `<id>` = uuid, `<no>` = personnel number.

General notes:

- Date inputs are `<input type="date">`. Playwright `fill()` takes `YYYY-MM-DD`. Displayed dates are `DD.MM.YYYY`.
- Checkboxes: use `check()` / `uncheck()`.
- Selects: `selectOption(value)`; values are the API values (`noise-85`, `declined`, `overdue`, `mandatory`, `hr`, …).
- Buttons a role may not use are **not rendered** (count = 0), not just disabled.
- Status badges carry `data-status` (`overdue`, `due_soon`, `ok`, `ended`, `blocked`). Many rows carry `data-*` attributes (listed below) for robust assertions.
- Dialogs are `<dialog>` elements; the dialog itself has `data-testid="<prefix>"`; it is removed from the DOM after close.
- On any 401 the app goes to `#/login`.

## Shell / navigation

| testid | What |
|---|---|
| `page-<nav>` | wrapper of the current page: `page-login`, `page-dashboard`, `page-employees` (list and detail), `page-plan`, `page-audit`, `page-admin` |
| `page-error` | inline error when a page cannot load |
| `nav-brand` | app name / link to dashboard |
| `nav-dashboard` | nav link Übersicht |
| `nav-employees` | nav link Mitarbeitende |
| `nav-plan` | nav link Planung |
| `nav-audit` | nav link Prüfprotokoll (only auditor, admin) |
| `nav-admin` | nav link Verwaltung (only admin) |
| `nav-user` | display name of the logged-in user |
| `nav-role` | German role label; `data-role` = `admin`/`hr`/`physician`/`auditor` |
| `nav-logout` | Abmelden button |
| `app-toast` | toast message (errors: `role=alert`; success messages too). Several may exist |

## Login `#/login`

| testid | What |
|---|---|
| `login-form` | the form |
| `login-username` | username input |
| `login-password` | password input |
| `login-submit` | Anmelden button |
| `login-error` | inline error (wrong password etc.); `hidden` when no error |
| `login-demo-hint` | demo hint box (users admin, hr, doc, audit; password demo1234!) |

## Dashboard `#/`

| testid | What |
|---|---|
| `dashboard-tiles` | tile container |
| `dashboard-count-overdue` | number of overdue obligations |
| `dashboard-count-blocked` | number of blocked employees |
| `dashboard-count-due-soon` | number due within 60 days |
| `dashboard-count-offers-pending` | pending offers |
| `dashboard-count-employees` | number of employees |
| `dashboard-blocked-table` | table of blocked employees |
| `dashboard-blocked-row-<employee_id>` | one blocked employee row |
| `dashboard-overdue-table` | overdue obligations table |
| `dashboard-overdue-row-<employee_id>-<code>` | row; `data-status`, `data-kind`, `data-blocking`, `data-occasion`, `data-employee` |
| `dashboard-due-soon-table` | due-soon obligations table |
| `dashboard-due-soon-row-<employee_id>-<code>` | row, same data attributes |

## Employees list `#/employees`

| testid | What |
|---|---|
| `employees-search` | search input (server `?q=`, debounced 250 ms) |
| `employees-new` | "Neue/r Mitarbeiter/in" button (hr, admin) |
| `employees-table` | list table |
| `employees-row-<no>` | row by **personnel number**; `data-id`, `data-status`, `data-blocked` |
| `employees-link-<id>` | name link to the detail page |
| `employees-status-<id>` | status badge (`gesperrt` if blocked, else status) |

### Dialog "Neue/r Mitarbeiter/in" (prefix `employee-form`)

`employee-form` (dialog), `employee-form-personnel-no`, `employee-form-first-name`, `employee-form-last-name`,
`employee-form-birth-date` (optional), `employee-form-department`, `employee-form-entry-date` (default today),
`employee-form-submit`, `employee-form-cancel`, `employee-form-error`. After success the app navigates to `#/employees/<id>`.

## Employee detail `#/employees/:id`

| testid | What |
|---|---|
| `employee-back` | link back to the list |
| `employee-print-record` | "Vorsorgekartei drucken": `<a target=_blank>` to `/api/employees/:id/record?format=html` (hr, auditor, admin) |
| `employee-edit` | "Austritt / Abteilung" button (hr, admin) |
| `employee-legal-hold` | "Legal Hold" button (admin) |
| `employee-blocked-banner` | red banner "Tätigkeit gesperrt – Pflichtvorsorge fehlt"; absent when not blocked |
| `employee-blocked-occasions` | list in the banner; each `li` has `data-occasion=<code>` |
| `employee-master` | master data block |
| `employee-personnel-no`, `employee-name`, `employee-birth-date`, `employee-department`, `employee-entry-date`, `employee-exit-date`, `employee-next-due`, `employee-legal-hold-state` | master data values (dates as DD.MM.YYYY, `–` when empty) |
| `employee-add-exposure` | "Tätigkeit hinzufügen" (hr, admin) |
| `employee-exposures-table` | exposures table |
| `exposures-row-<code>` | exposure row; `data-id`, `data-ended`. (Two exposures of the same occasion share the id.) |
| `exposures-end-<code>` | "Tätigkeit beenden" on an open exposure (hr, admin); `data-id` |
| `employee-obligations-table` | obligations table |
| `obligations-row-<code>` | obligation row; `data-status`, `data-kind`, `data-blocking` (`true`/`false`) |
| `obligations-due-<code>` | due date cell text |
| `obligations-status-<code>` | status badge (`data-status`) |
| `obligations-blocking-<code>` | "gesperrt" badge or "nein" |
| `obligations-check-<code>` | row shortcut "Vorsorge erfassen" (physician), pre-selects the occasion |
| `obligations-offer-<code>` | row shortcut "Angebot senden" (hr, admin; kind offer or status ended) |
| `employee-send-offer` | "Angebot senden" (hr, admin) |
| `employee-offers-table` | offers table (all rows incl. response rows, newest first) |
| `offers-row-<code>` | offer row; `data-id`, `data-response` (`pending`/`accepted`/`declined`), `data-offered-on`. Several rows per occasion are normal |
| `offers-respond-<code>` | "Antwort erfassen" on the open pending offer (hr, physician, admin); `data-id` |
| `employee-record-check` | "Vorsorge erfassen" (physician only) |
| `employee-checks-table` | checks table (newest first) |
| `checks-row-<check_id>` | check row; `data-occasion`, `data-superseded` (`true`/`false`), `data-performed-on`; class `row-superseded` = struck through |
| `checks-state-<check_id>` | badge `gültig` or `ersetzt` |
| `checks-superseded-reason-<check_id>` | on a superseded check: "Ersetzt am … Grund: <reason>" |
| `checks-correct-<check_id>` | "Korrigieren" on a non-superseded check (physician). Tip: `page.locator('[data-testid^="checks-row-"][data-occasion="noise-85"][data-superseded="false"] [data-testid^="checks-correct-"]')` |

### Dialogs on the employee page

Each field id is `<prefix>-<field name with _ → ->`; each dialog has `<prefix>-submit`, `<prefix>-cancel`, `<prefix>-error`.
A select with occasion info has `<prefix>-occasion-info` (shows kind label and legal_ref).

| prefix | Fields |
|---|---|
| `exposure-form` | `exposure-form-occasion` (select, all active occasions), `exposure-form-start-date` (default today), `exposure-form-note` |
| `exposure-end-form` | `exposure-end-form-end-date` (default today) |
| `offer-form` | `offer-form-occasion` (occasions of the employee's exposures), `offer-form-offered-on` (default today) |
| `response-form` | `response-form-response` (`accepted`/`declined`), `response-form-responded-on` (default today) |
| `check-form` | `check-form-occasion` (occasions of the employee's exposures), `check-form-performed-on` (default today), `check-form-physician-name` (default user display name), `check-form-certificate-issued` (checkbox, default checked), `check-form-next-due-on` (optional) |
| `correct-form` | same fields as check form with prefix `correct-form-` (occasion locked, prefilled from the old check) + `correct-form-correction-reason` (required) |
| `exit-form` | `exit-form-exit-date`, `exit-form-department` (PATCH sends only changed fields) |
| `hold-form` | `hold-form-legal-hold` (checkbox), `hold-form-reason` (required) |

## Plan `#/plan`

| testid | What |
|---|---|
| `plan-filter-status` | select: `''` (Alle), `blocked`, `overdue`, `due_soon`, `ok`, `ended` (client-side filter) |
| `plan-filter-kind` | select: `''`, `mandatory`, `offer`, `wish` (client-side filter) |
| `plan-from`, `plan-to` | date inputs, sent as `?from=&to=` (empty = server default) |
| `plan-count` | text "N von M Terminen" |
| `plan-table` | table |
| `plan-row-<employee_id>-<code>` | row; `data-status`, `data-kind`, `data-blocking`, `data-occasion`, `data-employee` |

## Audit `#/audit` (auditor, admin)

| testid | What |
|---|---|
| `audit-verify` | "Kette prüfen" button |
| `audit-verify-result` | result box; `data-ok` = `true`/`false`, `data-first-bad-seq` = seq or empty. Text "Kette intakt. N Einträge geprüft …" or "Kette gebrochen ab Eintrag Nr. <seq>." The bad row also gets class `row-blocked` |
| `audit-verify-data` | data part of the result box; `audit-verify-result` has `data-data-ok` = `true`/`false`. Text "Die Daten stimmen mit dem Prüfprotokoll überein." or "Daten weichen vom Prüfprotokoll ab: N Datensatz/Datensätze." |
| `audit-mismatch-<entity_id>` | one list item per data mismatch, e.g. "Vorsorge 1a2b3c4d: Felder geändert: physician_name" |
| `audit-filter-entity` | entity_id filter input |
| `audit-limit` | limit select (50, 200, 1000; default 200) |
| `audit-filter-apply` | Filtern button |
| `audit-table` | audit table (order as returned by the API) |
| `audit-row-<seq>` | row; `data-action`, `data-entity` |

## Admin `#/admin` (admin)

| testid | What |
|---|---|
| `admin-users-table` | users table |
| `admin-user-row-<username>` | user row |
| `admin-new-user` | "Neuer Benutzer" button |
| `admin-retention-table` | retention table |
| `admin-retention-row-<employee_id>` | row; `data-expired`, `data-legal-hold` |
| `admin-legal-hold-<employee_id>` | "Legal Hold setzen/aufheben" → opens `hold-form` |
| `admin-purge-dry-run` | "Löschlauf simulieren" (POST purge `dry_run:true`) |
| `admin-purge-run` | "Abgelaufene endgültig löschen" → opens confirmation |
| `admin-purge-result` | result box; `data-dry-run` (`true`/`false`), `data-purged-count` |
| `admin-purge-purged` | list of (would be) purged employees; each `li` `data-id`, text = name |
| `admin-purge-kept` | list kept under legal hold; each `li` `data-id` |
| `admin-catalog-table` | read-only catalog |
| `admin-catalog-row-<code>` | catalog row |

### Dialogs on the admin page

| prefix | Fields |
|---|---|
| `user-form` | `user-form-username`, `user-form-display-name`, `user-form-role` (`hr`/`physician`/`auditor`/`admin`), `user-form-password` |
| `purge-confirm` | no fields; `purge-confirm-submit` = "Endgültig löschen", `purge-confirm-cancel` |
| `hold-form` | see employee page |

## Added by the orchestrator (2026-12-02)

| Test id | What |
|---|---|
| `obligations-post-exposure-<code>` | badge "nachgehend" on an obligation row in the post-exposure phase (§ 5 (3) ArbMedVV) |

`obligations-offer-<code>` now also shows for rows in the post-exposure phase.

## Added in version 0.5 (corrections and voids)

Statuses: badges and rows now also carry `data-status` = `offered` (amber, "angeboten") and `done` (green, "erledigt").
The plan status filter has the values `offered` and `done`.

| testid | What |
|---|---|
| `dashboard-offered-table`, `dashboard-offered-row-<employee_id>-<code>` | section "Angeboten": obligations with status `offered` (shown when the API sends `offered`) |
| `obligations-basis-<code>` | small hint "Grundlage: Regel/Arzt/Tätigkeitsbeginn/nachgehend" under the due date; `data-basis` = `rule`/`physician`/`start`/`post_exposure`. Absent when the API sends no `due_basis`. Obligation rows also carry `data-basis` |
| `employee-correct` | "Stammdaten korrigieren" (hr, admin) → dialog `employee-correct-form` |
| `employee-rehire` | "Wiedereinstellung" (hr, admin; only when an exit date is set) → dialog `rehire-form` |
| `exposures-row-<code>` | now also `data-superseded`, `data-voided` (`true`/`false`); superseded and voided rows have class `row-superseded` |
| `exposures-state-<exposure_id>` | badge `gültig`, `ersetzt` or `storniert` |
| `exposures-history-<exposure_id>` | correction reason and void reason text |
| `exposures-correct-<exposure_id>` | "Korrigieren" (hr, admin; valid rows only) → `exposure-correct-form` |
| `exposures-reopen-<exposure_id>` | "Wieder aufnehmen" (hr, admin; ended valid rows, employee without exit) → `exposure-reopen-form` |
| `exposures-void-<exposure_id>` | "Stornieren" (hr, admin; valid rows) → `exposure-void-form` |
| `offers-row-<code>` | now also `data-voided` and `data-latest` (`true` = the newest valid row of its offer) |
| `offers-state-<offer_id>` | badge `storniert` on voided rows |
| `offers-history-<offer_id>` | correction reason and void reason text |
| `offers-correct-<offer_id>` | "Antwort korrigieren" on the newest answered row (hr, physician, admin) → `offer-correct-form` |
| `offers-void-<offer_id>` | "Angebot stornieren" (pending row) or "Antwort stornieren" (answer row), newest valid row only (hr, admin) → `offer-void-form` |
| `checks-row-<check_id>` | now also `data-voided` |
| `checks-state-<check_id>` | now also `storniert` |
| `checks-void-reason-<check_id>` | "Storniert am … Grund: …" |
| `checks-void-<check_id>` | "Stornieren" (physician; valid rows only) → `check-void-form` |

| Dialog prefix | Fields |
|---|---|
| `check-void-form` | `check-void-form-reason` (required) |
| `offer-void-form` | `offer-void-form-reason` (required) |
| `offer-correct-form` | `offer-correct-form-response`, `offer-correct-form-responded-on`, `offer-correct-form-correction-reason` (required) |
| `employee-correct-form` | `employee-correct-form-personnel-no`, `-first-name`, `-last-name`, `-birth-date`, `-entry-date`, `-reason` (required); only changed fields are sent |
| `rehire-form` | `rehire-form-rehire-date`, `rehire-form-occasion` (optional new activity, starts on the re-hire date), `rehire-form-reason` (optional) |
| `exposure-correct-form` | `exposure-correct-form-occasion`, `-start-date`, `-end-date` (empty = open), `-note`, `-correction-reason` (required) |
| `exposure-reopen-form` | `exposure-reopen-form-reason` (required) |
| `exposure-void-form` | `exposure-void-form-reason` (required) |
| `exit-form` | now also `exit-form-reason`; required when an existing exit date changes or is removed (client check, then server 400) |
