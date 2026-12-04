# Vorsorge-Kompass backend

Node 22 (ESM), Fastify 5, `pg`. Contract: [`../docs/SPEC.md`](../docs/SPEC.md).

## Run

```sh
npm install
DATABASE_URL=postgres://ohs:ohs@127.0.0.1:5432/ohs SEED_DEMO=true npm start
```

At start the server runs the migrations (`migrations/NNN_*.sql`, recorded in
`schema_migrations`), upserts the catalog, creates the demo users and loads the demo
seed (only with `SEED_DEMO=true` and an empty `employees` table), then listens on
`0.0.0.0:PORT`.

| Env | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | `postgres://ohs:ohs@127.0.0.1:5432/ohs` | Postgres 15 |
| `PORT` | `8080` | |
| `SESSION_SECRET` | random per start | signs the `ohs_session` cookie |
| `SEED_DEMO` | unset | `true`: demo users (`admin`, `hr`, `doc`, `audit`, password `demo1234!`) and demo employees |
| `APP_NOW` | unset | fixes "today" (`YYYY-MM-DD`) |
| `TZ` | | set `Europe/Berlin`; "today" is always computed in Europe/Berlin |
| `CATALOG_PATH` | `../catalog/occasions.json` | relative to `backend/` |
| `SEED_PATH` | `../catalog/demo-seed.json` | relative to `backend/` |
| `STATIC_DIR` | `../frontend` | served at `/` |
| `COOKIE_SECURE` | unset | `true` adds `Secure` to the cookie (behind HTTPS) |
| `LOG_LEVEL` | `info` | |

## Endpoints

All of spec section 5: login, logout, me, health, dashboard, occasions, employees
(list, create, detail, patch), exposures (create, end), offers (create, response),
checks (create, correct), plan, record (`?format=json|html`), audit, audit/verify,
retention, legal-hold, retention/purge, users (list, create).

## Layout

| File | Content |
|---|---|
| `src/server.js` | entry point (env, migrations, catalog, seed, listen) |
| `src/app.js` | routes, role guard, error shape |
| `src/rules.js` | pure planning engine and calendar date arithmetic |
| `src/store.js` | queries and write operations (each writes its audit row) |
| `src/audit.js` | canonical JSON, hash chain append (advisory lock), chain verify and data cross-check |
| `src/catalog.js` | catalog upsert, demo users, demo seed |
| `src/record-html.js` | printable Vorsorgekartei |
| `migrations/` | schema, append-only triggers, `retention_until()`, `purge_expired()`, guard triggers on `employees` and `exposures` (004) |

## Pseudonymised audit log

The audit log is append-only and is never purged; the retention purge deletes only the
employee's records. So audit payloads must not hold personal data of the employee: they
identify an employee only by `employee_id` and `personnel_no`. First name, last name and
birth date never go into a payload; `employee.create` lists only which of these fields were
set (`master_data_set`), and `employee.update` lists `changed_fields` with old and new values
of `department` and `exit_date` only. After a purge, the personnel number in the audit log
has no link to a person any more, and the hash chain still verifies. Actor usernames stay
(staff accounts, not data subjects). The Vorsorgekartei takes the name from the
`employees` table, never from the audit log.

## Integrity: triggers and verify

Triggers refuse UPDATE and DELETE on `checks`, `offers` and `audit_log`. On `employees`
they allow UPDATE only of `department`, `exit_date` and `legal_hold`; on `exposures` only
of `end_date`. DELETE on these four tables works only inside `purge_expired()`, which sets
the transaction-local flag `ohs.purge = on`.

**The `ohs.purge` flag and the triggers guard against mistakes. They are not a security
barrier against a database owner.** An owner can set the flag, disable a trigger or use
`session_replication_role = replica`. Tampering is found by `GET /api/audit/verify`:

1. It recomputes the hash chain of `audit_log` (`first_bad_seq`).
2. It replays the audit payloads into the expected rows and compares them with the current
   rows of `employees`, `exposures`, `offers` and `checks` (`data_ok`, `mismatches`).
   A changed field, a row without an audit row and a missing row are mismatches. Rows of
   a purged employee (audit row `retention.purge`) are not.

Limits of the data check:

- First name, last name and birth date are not covered. They never go into the audit log
  (see above), and an unsalted hash of a name would be personal data too.
- `created_at` is not covered.
- An owner who rewrites the whole audit log and recomputes every hash passes both checks.
  To find that, keep the last hash outside the database (for example print it with each
  Vorsorgekartei, or store it in a second system) and compare.

A real purge also writes one `retention.purge_skipped_hold` row (personnel_no,
retention_until) for each expired employee under legal hold.

## Test

```sh
../scripts/test-db.sh up
DATABASE_URL=postgres://ohs:ohs@127.0.0.1:21101/ohs_test npm test
../scripts/test-db.sh down
```

`DATABASE_URL` defaults to the test database above. Each test file runs in its own
Postgres schema, so files run in parallel. `test/rules.test.js` needs no database.
`test/seed.test.js` uses the real `catalog/` files and checks the expected numbers in
`catalog/README.md`; the other tests use `test/fixtures/occasions.json`.
