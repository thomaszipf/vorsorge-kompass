-- Vorsorge-Kompass schema (spec section 2).
-- No column for medical findings exists, and none may be added.

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username      text NOT NULL UNIQUE,
  display_name  text NOT NULL,
  role          text NOT NULL CHECK (role IN ('admin', 'hr', 'physician', 'auditor')),
  password_hash text NOT NULL,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE occasions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  text NOT NULL,
  catalog_version       text NOT NULL,
  title_de              text NOT NULL,
  kind                  text NOT NULL CHECK (kind IN ('mandatory', 'offer', 'wish')),
  legal_ref             text NOT NULL,
  first_before_start    boolean NOT NULL DEFAULT false,
  first_followup_months integer,
  followup_months       integer,
  post_exposure_offer   boolean NOT NULL DEFAULT false,
  post_exposure_months  integer,
  retention_years       integer NOT NULL DEFAULT 15,
  source                text NOT NULL,
  active                boolean NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, catalog_version)
);

CREATE TABLE employees (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  personnel_no text NOT NULL UNIQUE,
  first_name   text NOT NULL,
  last_name    text NOT NULL,
  birth_date   date,
  department   text NOT NULL,
  entry_date   date NOT NULL,
  exit_date    date,
  legal_hold   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE exposures (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id),
  occasion_id uuid NOT NULL REFERENCES occasions(id),
  start_date  date NOT NULL,
  end_date    date,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX exposures_employee_idx ON exposures(employee_id);

-- Append-only. A response is a new row with the same (employee, occasion, offered_on).
CREATE TABLE offers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id  uuid NOT NULL REFERENCES employees(id),
  occasion_id  uuid NOT NULL REFERENCES occasions(id),
  offered_on   date NOT NULL,
  response     text NOT NULL DEFAULT 'pending' CHECK (response IN ('pending', 'accepted', 'declined')),
  responded_on date,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX offers_employee_idx ON offers(employee_id);

-- Append-only "Vorsorgebescheinigung" data (section 6 (3) ArbMedVV). No findings field.
CREATE TABLE checks (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id        uuid NOT NULL REFERENCES employees(id),
  occasion_id        uuid NOT NULL REFERENCES occasions(id),
  performed_on       date NOT NULL,
  physician_name     text NOT NULL,
  certificate_issued boolean NOT NULL,
  next_due_on        date,
  supersedes_id      uuid REFERENCES checks(id),
  correction_reason  text,
  recorded_by        uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((supersedes_id IS NULL) = (correction_reason IS NULL))
);
CREATE INDEX checks_employee_idx ON checks(employee_id);
CREATE UNIQUE INDEX checks_supersedes_once ON checks(supersedes_id) WHERE supersedes_id IS NOT NULL;

CREATE TABLE audit_log (
  seq        bigserial PRIMARY KEY,
  at         timestamptz NOT NULL,
  actor_id   uuid,
  action     text NOT NULL,
  entity     text NOT NULL,
  entity_id  uuid,
  payload    jsonb NOT NULL,
  prev_hash  text NOT NULL,
  hash       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_entity_idx ON audit_log(entity_id);

CREATE TABLE settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO settings (key, value) VALUES ('default_retention_years', '15');
