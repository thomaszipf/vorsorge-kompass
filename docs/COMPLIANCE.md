# Compliance mapping: Vorsorge-Kompass

- **Reads:** [SPEC.md](SPEC.md)
- **Status:** draft for review. This is not legal advice. A specialist (Fachkraft für
  Arbeitssicherheit, company physician, data protection officer) must check it before
  productive use.

## 1. Sources

All sources were read on **2026-12-02**.

| Id | Source | URL |
|---|---|---|
| S1 | ArbMedVV, last amended by Art. 1 V v. 11.5.2026 (BGBl. 2026 I Nr. 136) | https://www.gesetze-im-internet.de/arbmedvv/BJNR276810008.html |
| S2 | ArbMedVV Anhang (occasions) | https://www.gesetze-im-internet.de/arbmedvv/anhang.html |
| S3 | AMR 2.1 "Fristen für die Veranlassung/das Angebot arbeitsmedizinischer Vorsorge", Ausgabe Juli 2016, last amended GMBl Nr. 20 of 18 July 2025, S. 405 (text read on the BGN mirror, because baua.de refuses automated clients) | https://vorschriften.bgn-branchenwissen.de/daten/tr/amr2_1/3.htm |
| S4 | AMR 6.1 "Fristen für die Aufbewahrung ärztlicher Unterlagen", GMBl 2014 S. 90 | https://vorschriften.bgn-branchenwissen.de/daten/tr/amr6_1/3.htm |
| S5 | AMR 6.3 "Vorsorgebescheinigung", GMBl 2014 S. 100 | https://vorschriften.bgn-branchenwissen.de/daten/tr/amr6_3/titel.htm |
| S6 | GefStoffV, last amended by Art. 1 V v. 19.11.2026 (BGBl. 2026 I Nr. 351), § 10a | https://www.gesetze-im-internet.de/gefstoffv_2010/__10a.html |
| S7 | GefStoffV § 14 (now: Abs. 3 and 4 "weggefallen") | https://www.gesetze-im-internet.de/gefstoffv_2010/__14.html |
| S8 | Regulation (EU) 2016/679 (GDPR / DSGVO) | https://eur-lex.europa.eu/eli/reg/2016/679/oj |
| S9 | BAuA index of all AMR (official publication; blocks automated clients) | https://www.baua.de/DE/Angebote/Regelwerk/AMR/AMR.html |
| S10 | AMR 13.3 (natural UV radiation), AMR 14.3 (display work), AMR 13.1 (extreme heat) | https://vorschriften.bgn-branchenwissen.de/daten/tr/amr13_3/titel.htm, https://vorschriften.bgn-branchenwissen.de/daten/tr/amr14_3/titel.htm, https://vorschriften.bgn-branchenwissen.de/daten/tr/amr13_1/titel.htm |

## 2. Requirement to feature mapping

| # | Legal requirement | What the law says (short) | App feature | Status |
|---|---|---|---|---|
| R1 | § 3 (4) Satz 1 ArbMedVV (S1) | The employer keeps a Vorsorgekartei: that, when and for which occasion Vorsorge took place. It can be automated. | Tables `checks` and `offers`; `GET /api/employees/:id/record` (Vorsorgekartei, json and printable html). | Covered |
| R2 | § 3 (4) Satz 3 and 4 ArbMedVV | Copy to the authority on order. Copy to the employee at the end of employment. | Record export per employee (html print, json). | Covered (export); handover to the employee is a manual step |
| R3 | § 3 (4) Satz 2 ArbMedVV | Keep the data **until the end of employment, then delete**, unless other legal provisions or AMR say otherwise. | Retention engine (spec section 6). **Conflict, see section 4.1.** | Open |
| R4 | § 4 (1) ArbMedVV | Pflichtvorsorge before the activity starts and then at regular intervals. | Occasions of kind `mandatory`, `first_before_start: true`; planning engine computes `due_on`. | Covered |
| R5 | § 4 (2) ArbMedVV | The employer may let the employee do the activity **only after** participation in Pflichtvorsorge. | `blocking: true` when kind `mandatory` and (no check and today ≥ start, or overdue). Dashboard tile "gesperrt", block banner. | Covered. The app shows the block. It cannot stop the activity itself. |
| R6 | § 5 (1) ArbMedVV | Angebotsvorsorge before the activity and at regular intervals. A declined offer does **not** end the duty to offer again. | Kind `offer`; append-only `offers` rows with response; next offer due at the interval also after `declined`. | Covered |
| R7 | § 5 (2) ArbMedVV | Offer at once when the employer learns of a work-related illness (also to comparable employees). | Manual offer (`POST /api/employees/:id/offers`). No trigger. | Partly covered |
| R8 | § 5 (3) ArbMedVV, Anhang Teil 1 (3) (S2) | Nachgehende Vorsorge after certain activities (carcinogens/mutagens 1A/1B, lead, high-temperature wool), also for former employees. At the end of employment the duty goes to the accident insurance (Unfallversicherungsträger) if the employee consents. | `post_exposure_offer: true`, `post_exposure_months: 36` on `carcinogen-listed-substance`, `carcinogen-other-substance`, `lead-above-15ug`. | Partly covered. The transfer to the Unfallversicherungsträger and the consent are not modelled. |
| R9 | § 5a ArbMedVV | Wunschvorsorge: the employer must enable Vorsorge on request, unless no health damage is expected. | Occasion `wish-generic` (kind `wish`); the exposure row records the request date. Never blocking. | Covered (simple) |
| R10 | § 6 (3) Nr. 1 and 2 ArbMedVV | The physician records result and findings. The employee may receive the result. | **Not in the app.** No findings field exists anywhere. | Covered by design (out of scope) |
| R11 | § 6 (3) Nr. 3 ArbMedVV, AMR 6.3 (S5) | The employer receives only a Vorsorgebescheinigung: that, when, for which occasion, and when the next Vorsorge is indicated. | `checks`: `performed_on`, occasion, `certificate_issued`, `next_due_on`, `physician_name`. No other medical data. | Covered |
| R12 | § 6 (4) ArbMedVV | The physician tells the employer if protective measures are not sufficient. A change of activity for reasons in the person only with the employee's consent. | Not modelled. Such messages stay outside the app. | Not covered |
| R13 | AMR 2.1 Nr. 3 (S3) | First Vorsorge within 3 months before the activity. Second: 6 months (wet work, H334/H317 sensitisers, sensitising/toxic biological agents), 24 months (tropics), 12 months (all others). Every further one, also nachgehende: 36 months. These are maximum intervals; the physician may only shorten. | Catalog fields `first_followup_months`, `followup_months`, `post_exposure_months`; certificate `next_due_on` overrides the default. `check.mjs` rejects intervals > 36 months. | Covered, see 4.2 |
| R14 | AMR 2.1 Nr. 3 (8) and (9) | Several occasions: aim for one common date. After a declined offer, the next offer uses the maximum interval; with several occasions the shortest interval counts. | One row per occasion; the employee's "next date" is the earliest. | Partly covered |
| R15 | AMR 6.1 Nr. 3 (S4) | The **physician's** records: 40 years after the last Vorsorge for carcinogens/mutagens; 40 years recommended for long-latency occupational diseases; else 10 years. | Not the employer's record. Physician records stay with the physician. | Out of scope; informs retention values |
| R16 | GefStoffV § 10a (1), (2) Nr. 1 (S6) | The employer keeps a register (Expositionsverzeichnis) of employees with exposure to carcinogenic/mutagenic 1A/1B substances: activity, level and duration of exposure. Keep it **40 years after the end of exposure** (reproductive toxic 1A/1B: 5 years). Give the employee an extract at the end of employment. | Carcinogen occasions have `retention_years: 40`. The exposure row holds activity and dates. The level of exposure is free text in `note` only. | Partly covered, see 4.3 |
| R17 | DSGVO Art. 9 (1), (2) b and h (S8) | Data about occupational health checks are health data (special category). Processing needs a legal basis in employment/occupational medicine law. | Data minimisation by design: no findings, only certificate data. Role model (`hr`, `physician`, `auditor`, `admin`). | Partly covered, see 4.4 |
| R18 | DSGVO Art. 5 (1) c and e (S8) | Data minimisation; storage limitation: keep personal data no longer than necessary. | Retention engine; `purge_expired`; purge audit row with personnel_no and counts only. | Covered technically; the retention period needs a legal basis (4.1) |
| R19 | DSGVO Art. 17 (3) b and e, Art. 18 (S8) | Erasure does not apply where law requires retention or for legal claims. | `legal_hold` flag; purge skips held employees. A real purge writes one audit row `retention.purge_skipped_hold` (personnel_no, retention_until, no names) per skipped employee. | Covered |
| R20 | Proof value (not a single legal rule) | An inspector, the BG or a court can ask for proof years later. | Append-only `checks`, `offers`, `audit_log`; guarded updates on `employees`, `exposures`; hash chain; `GET /api/audit/verify` checks the chain and compares the data rows with the audit log. Corrections are new rows with `supersedes_id` and reason. | Covered. Names and birth date are outside the data check (pseudonymised audit). |

## 3. Occasion catalog

`catalog/occasions.json` holds 31 occasions: 17 mandatory, 13 offer, 1 wish. Each entry
names its paragraph in the ArbMedVV Anhang (S2) and the AMR 2.1 rule (S3) that gave the
interval. The validator `catalog/check.mjs` checks structure, sources and the scenario
coverage of the demo seed.

## 4. Findings and decisions

### 4.1 Retention of the employer record conflicts with § 3 (4) ArbMedVV

§ 3 (4) Satz 2 ArbMedVV says: keep the Vorsorgekartei data until the end of employment,
then delete them, unless legal provisions or AMR say otherwise. The intent asks for
15 years after exit. The law gives a longer period only in these cases:

- GefStoffV § 10a: 40 years for the exposure register (carcinogens/mutagens 1A/1B),
  5 years for reproductive toxic 1A/1B.
- AMR 6.1: 40 years, but for the **physician's** records, not for the employer's card.

**Effect.** A fixed 15-year retention for all occasions needs its own legal basis under
DSGVO Art. 6 and Art. 9, for example the defence of legal claims (Art. 9 (2) f,
Art. 17 (3) e). This basis is not given by the ArbMedVV.

**Decision for the demo.** Keep 15 years (product requirement) and 40 years (carcinogens).
Mark it as an open item. Before productive use, the data protection officer must
document the purpose and the legal basis, or the setting `default_retention_years` must
change to "delete at exit" for occasions without a special rule.

### 4.2 Intervals

- The AMR 2.1 values are maximum intervals. The app uses them as defaults. The
  physician's `next_due_on` on the certificate wins, also when it is shorter.
- **Post-exposure timing.** AMR 2.1 Nr. 3 (3) counts 36 months from the **previous
  Vorsorge**. The spec counts from the **end of exposure** (`end_date +
  post_exposure_months`). The spec value can be later than the AMR value (demo P-1005:
  AMR ≈ +295 days, spec ≈ +335 days). Recommendation for the backend: use the earlier of
  (last check + 36 months) and (end of exposure + 36 months).
- **Sensitisers.** The 6-month second Vorsorge applies when the risk assessment shows
  H334 or H317. The catalog uses 6 months for `isocyanates-mandatory`,
  `sensitising-substances-other` and wet work. For other substance occasions the
  catalog uses 12 months; the physician must shorten when the substance is a
  sensitiser.
- **Natural UV (AMR 13.3).** The second Vorsorge should be after the first summer, in
  the same calendar year. The catalog keeps the 12-month maximum.
- **Wunschvorsorge.** AMR 2.1 sets no interval. The catalog uses 12/36 months and marks
  it "(Default AMR 2.1, verify)".

### 4.3 Corrections to the brief

- **GefStoffV § 14 (3) is repealed.** The 40-year rule is now **GefStoffV § 10a (2)
  Nr. 1** (S6, S7). Spec section 9 item 2 named § 14 (3) before. The
  orchestrator owns these files and should correct the reference.
- **Wet work.** The mandatory threshold is "regelmäßig **vier Stunden oder mehr** je
  Tag" (≥ 4 h), not "more than 4 h". The offer threshold is "mehr als zwei Stunden"
  (> 2 h). The catalog uses the law text.
- **Laser.** The Anhang names only **incoherent** artificial optical radiation
  (Teil 3 (1) Nr. 6 and (2) Nr. 3). Laser radiation is not a Vorsorge occasion. The
  catalog has no laser entry.
- **Lead.** The current text (amendment of 11 May 2026, which implements Directive
  (EU) 2024/869) sets the threshold at 15 µg/m³. The catalog uses 15 µg/m³. Older
  secondary sources show a higher value.
- **Expositionsverzeichnis.** § 10a needs the level and the duration of exposure. The
  app stores activity and dates, but the level only as free text. A real register needs
  a structured field (value, unit, measurement basis).

### 4.4 Health data (DSGVO Art. 9)

- The certificate data (that, when, which occasion) are health data, because the
  occasion tells about an exposure and a medical contact.
- Access must follow need to know. HR sees the plan and the certificate data. No role
  sees findings, because the app stores none.
- Productive use needs: a record of processing (Art. 30), a data protection impact
  assessment check (Art. 35), encryption at rest and in transit, SSO, and a deletion
  concept.

## 5. Not covered: verify before productive use

1. **Retention basis (4.1).** 15 years is a product requirement, not law. Get a decision
   from the data protection officer.
2. **AMR text.** baua.de blocked automated access on 2026-12-02. The AMR 2.1 text was
   read on the BGN mirror (state: GMBl 18 July 2025). Compare with the official BAuA
   version.
3. **Spec reference** to GefStoffV § 14 (3) must change to § 10a (2) (4.3).
   **Resolved:** the spec names § 10a (2) Nr. 1.
4. **Post-exposure timing** (4.2): backend rule differs from AMR 2.1 Nr. 3 (3).
   **Resolved:** spec § 3 uses the earlier of both dates.
5. **End-of-activity offers** in Anhang Teil 2 (2) Nr. 3 (biological agents after
   Pflichtvorsorge) and Teil 4 (2) Nr. 3 (after tropics) are one-time offers. The
   engine does not model them. HR must send them by hand.
6. **Transfer of nachgehende Vorsorge** to the Unfallversicherungsträger at the end of
   employment, with the employee's consent (§ 5 (3) Satz 2). Not modelled.
7. **§ 5 (2) offers** after a known work-related illness and for comparable employees.
   Manual only.
8. **Physician communications** under § 6 (4) (insufficient protection, change of
   activity). Not modelled.
9. **Vaccinations** (§ 6 (2) Satz 3) are part of Vorsorge for biological agents. The app
   has no vaccination offer record.
10. **Occasion catalog completeness.** The catalog has 31 representative occasions. It
    does not list every substance of Anhang Teil 1 (1) Nr. 1, every biological agent of
    Teil 2 (1), the genetic engineering rule Teil 2 (3), or the deviation rule
    Teil 1 (4). A real company derives its occasions from its own risk assessment
    (§ 3 (1) ArbMedVV, AMR 3.1).
11. **Eignungsuntersuchungen** (fitness-for-work examinations, for example driving,
    G 25) are not ArbMedVV Vorsorge. They are not in the catalog and must stay separate
    (§ 3 (3) Satz 3 ArbMedVV). Night work is also not ArbMedVV (ArbZG § 6 (3)).
12. **Radiation protection** (StrlSchV) and **compressed air** (DruckLV) have their own
    medical surveillance rules outside the ArbMedVV. Not covered.
13. **Copy to the employee at exit** (§ 3 (4) Satz 4 ArbMedVV, GefStoffV § 10a (2))
    is not tracked as an event.
14. **Legal change process.** A change of the Anhang or the AMR needs a new
    `catalog_version`. Review the catalog at least once a year against S1 to S3.
