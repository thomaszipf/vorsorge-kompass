# Catalog and demo seed

| File | Content |
|---|---|
| `occasions.json` | Rule data: Vorsorge occasions with legal reference, kind, intervals, retention, sources (spec section 4) |
| `demo-seed.json` | 12 fictional employees for `SEED_DEMO=true` |
| `check.mjs` | Validator, Node 22, no dependencies: `node catalog/check.mjs` (exit 0 = valid) |

Legal background and open points: [`docs/COMPLIANCE.md`](../docs/COMPLIANCE.md).

## occasions.json

- 31 occasions: 17 `mandatory`, 13 `offer`, 1 `wish`.
- Law status: ArbMedVV as amended on 11 May 2026; AMR 2.1 as amended in GMBl of 18 July 2025.
  Texts read on 2026-12-02.
- `source` is a list separated by `; `. Each item starts with a source id from `sources`.
  The detail after the id names the rule that gave the value.
- Intervals follow AMR 2.1 Nr. 3. These are **maximum** intervals:
  - first Vorsorge: before the activity starts (not more than 3 months before), so
    `first_before_start` is `true` for every occasion;
  - second Vorsorge: 6 months for wet work and H334/H317 sensitisers, 24 months for tropics,
    12 months for all other occasions (`first_followup_months`), counted from the start of
    the activity ("nach Aufnahme der Tätigkeit");
  - every further Vorsorge, also post-exposure: 36 months (`followup_months`,
    `post_exposure_months`).
- `retention_years`: 40 for carcinogenic/germ-cell mutagenic category 1A/1B
  (GefStoffV § 10a (2) Nr. 1), else 15 (product requirement).
- Only `wish-generic` uses a value that the law does not fix. Its source says
  "(Default AMR 2.1, verify)".
  Since version 0.5 the engine ignores these intervals for kind `wish`: a Wunschvorsorge
  is a one-off and gets status `done` after its check.

## Demo seed: scenarios per employee

Offsets are days relative to "today" (`APP_NOW` or the real date). The example dates in
brackets are for `APP_NOW=2026-12-02`. Due dates use calendar months as in spec
section 3, so they move by ±1 day for other values of today.

Expected dashboard counts for the seed alone (before any E2E action):
**overdue 4** rows (P-1001, P-1002, P-1003, P-1004), **blocked 3** employees (P-1001,
P-1002, P-1003), **due soon 2** rows (P-1009 respiratory protection, P-1012),
**offered 1** row and **offers pending 1** (P-1009 display work). Since version 0.5 a
pending offer that covers the due date gives status `offered`, not `due_soon`. Retention: **expired 2** (P-1006, P-1007),
purge removes P-1006 only.

| personnel_no | Name, department | Scenario | What the app must show |
|---|---|---|---|
| P-1001 | Max Mustermann, Produktion | **Overdue mandatory.** `noise-85` since −2000 d. Checks at −2010 d (first, before start) and −1640 d (2nd). No `next_due_on`. | Due = −1640 d + 36 months ≈ **−544 d** (2025-06-06). Status `overdue`, `blocking: true`. Red block banner "gesperrt". |
| P-1002 | Erika Musterfrau, Labor | **Overdue mandatory with physician date.** `respiratory-protection-group-2-3` since −1200 d. Checks −1210 d and −850 d; the 2nd check has `next_due_offset_days: −30` (physician shortened the interval). | Due = **−30 d** (2026-11-02), from the certificate, not from the 36-month rule. Status `overdue`, blocked. |
| P-1003 | Jonas Platzhalter, Produktion | **New starter, blocked.** Entry and `noise-85` exposure at −3 d. No check. | Due = start = **−3 d** (2026-11-29). Status `overdue`, `blocking: true` (no check and today ≥ start, § 4 (2) ArbMedVV). Journey 3: physician records a check today → block ends, next due = today + 12 months. |
| P-1004 | Klara Testfeld, Verwaltung | **Declined display-work offer.** `display-work` since −400 d. One offer at −400 d, `declined` at −395 d. No check. | Kind `offer`, never blocking. `offer_state` = declined. The duty to offer again stays (§ 5 (1) Satz 3 ArbMedVV): the repeat offer is due at −400 d + 12 months ≈ **−35 d**, so the row is `overdue` (spec rule "no check → start_date" gives −400 d, also `overdue`). Not blocked. |
| P-1005 | Paul Beispiel, Produktion | **Exited 2 years ago, carcinogen → post-exposure offer.** Exit −760 d. `carcinogen-listed-substance` (chromium VI) −3000 d … −760 d. Checks −3010, −2650, −1560, −800 d. | Exposure ended, `post_exposure_offer` true: next post-exposure offer due **2027-09-23** (+295 d): the earlier of end + 36 months (2027-11-02) and last check −800 d + 36 months (2027-09-23), per spec section 3 decision 2026-12-02; inside the 12-month plan. Not blocked. Retention 40 years → `retention_until` ≈ 2064-11-02, not expired. Note: AMR 2.1 Nr. 3 (3) counts 36 months from the last Vorsorge; see compliance.md. |
| P-1006 | Otto Normal, Logistik | **Expired and purgeable.** Exit −5900 d (≈ 16.2 years). Only `noise-80` (15 years), −8000 … −5900 d. Offer −6400 d accepted, check −6380 d. | Latest of exit and records = exit −5900 d → `retention_until` = exit + 15 years ≈ **−421 d** (2025-10-07). `expired: true`, no hold. Purge dry run lists P-1006; purge deletes it and writes `retention.purge` with personnel_no and counts. |
| P-1007 | Greta Demo, Verwaltung | **Legal hold, expired by date.** Exit −6000 d. `display-work` −9000 … −6000 d, offer −6250 d accepted, check −6200 d. `legal_hold: true`. | `retention_until` ≈ −521 d (2025-06-29), `expired: true`, `legal_hold: true`. Purge keeps it (`kept_under_hold`). |
| P-1008 | Mia Fiktiv, Verwaltung | **All ok.** `display-work` since −1500 d, three accepted offers, checks −1505, −1140, −100 d. | Due = −100 d + 36 months ≈ **+996 d** (2029-08-24). Status `ok`. |
| P-1009 | Hans Probe, Produktion | **Several occasions.** `noise-85`, `welding-fume-above-3mg`, `respiratory-protection-group-2-3` since −1100 d, checks −1105 and −740 d each; the last respiratory check sets `next_due_offset_days: +30`. `display-work` starts at +10 d, offer at −5 d `pending`. | 4 rows. noise and welding: due ≈ **+355 d**, `ok`. Respiratory: due **+30 d** (2027-01-01), `due_soon`. Display work: due = start **+10 d**, `offered` (the pending offer covers the date), `offer_state` pending. Employee "next date" = earliest = +10 d. Not blocked. |
| P-1010 | Lotte Muster, Labor | **All ok, lab with biological agents.** `bio-lab-listed-agents` and `wet-work-2h` since −1000 d. Bio checks −1005, −640 d. Wet work offers accepted, checks −1005, −820 d (6-month second Vorsorge). | Bio: due ≈ **+456 d**, `ok`. Wet work: due ≈ **+275 d**, `ok`. |
| P-1011 | Fritz Erfunden, Logistik | **All ok, offer accepted.** `vibration-whole-body-0-5` (forklift) since −2000 d. Three accepted offers, checks −2005, −1640, −545 d. | Due ≈ **+551 d**, `ok`. |
| P-1012 | Hanna Exempel, Logistik | **Future starter.** Entry and `tropics-stay` at +14 d. No check. | Due = start = **+14 d** (2026-12-16), `due_soon`, **not yet blocked** (today < start). Blocked from +14 d if still no check. |

Unused in the seed but present for E2E journeys: `wet-work-4h`, `bio-healthcare-hbv-hcv`,
`carcinogen-other-substance`, `wish-generic` and the others in `occasions.json`. Journey 2
(new starter blocked) can use any `mandatory` code, for example `noise-85`. Journey 6
(exit → post-exposure offer) can use P-1005's pattern with a new employee and
`carcinogen-other-substance` or `carcinogen-listed-substance`.

All physician entries: "Dr. Anna Arbeitsmed". All names are fictional.
