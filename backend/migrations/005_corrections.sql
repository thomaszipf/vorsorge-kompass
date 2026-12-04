-- Corrections and voids (version 0.5; spec section 2).
-- A correction or a void is a new row. The old row stays and keeps its values.

-- ---------------------------------------------------------------- voids
-- One void row per voided row. A void row is append-only and never changes.

CREATE TABLE check_voids (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  check_id   uuid NOT NULL UNIQUE REFERENCES checks(id),
  reason     text NOT NULL CHECK (btrim(reason) <> ''),
  voided_by  uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE offer_voids (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id   uuid NOT NULL UNIQUE REFERENCES offers(id),
  reason     text NOT NULL CHECK (btrim(reason) <> ''),
  voided_by  uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE exposure_voids (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exposure_id uuid NOT NULL UNIQUE REFERENCES exposures(id),
  reason      text NOT NULL CHECK (btrim(reason) <> ''),
  voided_by   uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TRIGGER check_voids_append_only BEFORE UPDATE OR DELETE ON check_voids
  FOR EACH ROW EXECUTE FUNCTION ohs_reject_change('purgeable');
CREATE TRIGGER check_voids_no_truncate BEFORE TRUNCATE ON check_voids
  FOR EACH STATEMENT EXECUTE FUNCTION ohs_reject_truncate();
CREATE TRIGGER offer_voids_append_only BEFORE UPDATE OR DELETE ON offer_voids
  FOR EACH ROW EXECUTE FUNCTION ohs_reject_change('purgeable');
CREATE TRIGGER offer_voids_no_truncate BEFORE TRUNCATE ON offer_voids
  FOR EACH STATEMENT EXECUTE FUNCTION ohs_reject_truncate();
CREATE TRIGGER exposure_voids_append_only BEFORE UPDATE OR DELETE ON exposure_voids
  FOR EACH ROW EXECUTE FUNCTION ohs_reject_change('purgeable');
CREATE TRIGGER exposure_voids_no_truncate BEFORE TRUNCATE ON exposure_voids
  FOR EACH STATEMENT EXECUTE FUNCTION ohs_reject_truncate();

-- ---------------------------------------------------------------- correction columns

-- A corrected response is a new offer row that names the row it corrects.
ALTER TABLE offers ADD COLUMN supersedes_id uuid REFERENCES offers(id);
ALTER TABLE offers ADD COLUMN correction_reason text;
ALTER TABLE offers ADD CONSTRAINT offers_correction_pair CHECK ((supersedes_id IS NULL) = (correction_reason IS NULL));
CREATE UNIQUE INDEX offers_supersedes_once ON offers(supersedes_id) WHERE supersedes_id IS NOT NULL;

-- A corrected exposure is a new exposure row that names the row it corrects.
-- ended_by_exit: the exit of the employee set end_date; a change of the exit moves it.
ALTER TABLE exposures ADD COLUMN supersedes_id uuid REFERENCES exposures(id);
ALTER TABLE exposures ADD COLUMN correction_reason text;
ALTER TABLE exposures ADD COLUMN ended_by_exit boolean NOT NULL DEFAULT false;
ALTER TABLE exposures ADD CONSTRAINT exposures_correction_pair CHECK ((supersedes_id IS NULL) = (correction_reason IS NULL));
CREATE UNIQUE INDEX exposures_supersedes_once ON exposures(supersedes_id) WHERE supersedes_id IS NOT NULL;

-- ---------------------------------------------------------------- guards

-- Same as 004, plus: a column named '@col' in TG_ARGV may change only when the
-- transaction-local flag ohs.correction = 'on' (master-data correction, re-hire).
CREATE OR REPLACE FUNCTION ohs_guard_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bad text;
  corr boolean := coalesce(current_setting('ohs.correction', true), 'off') = 'on';
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF coalesce(current_setting('ohs.purge', true), 'off') = 'on' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'guarded table %: DELETE is not allowed', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation';
  END IF;
  SELECT string_agg(n.key, ', ' ORDER BY n.key) INTO bad
  FROM jsonb_each(to_jsonb(NEW)) n
  WHERE NOT (n.key = ANY (TG_ARGV))
    AND NOT (corr AND ('@' || n.key) = ANY (TG_ARGV))
    AND n.value IS DISTINCT FROM (to_jsonb(OLD) -> n.key);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'guarded table %: UPDATE of % is not allowed', TG_TABLE_NAME, bad
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER employees_guard ON employees;
CREATE TRIGGER employees_guard BEFORE UPDATE OR DELETE ON employees
  FOR EACH ROW EXECUTE FUNCTION ohs_guard_change('department', 'exit_date', 'legal_hold',
    '@personnel_no', '@first_name', '@last_name', '@birth_date', '@entry_date');

DROP TRIGGER exposures_guard ON exposures;
CREATE TRIGGER exposures_guard BEFORE UPDATE OR DELETE ON exposures
  FOR EACH ROW EXECUTE FUNCTION ohs_guard_change('end_date', 'ended_by_exit');

-- Catalogue versions are immutable: a changed rule needs a new catalog_version.
CREATE TRIGGER occasions_immutable BEFORE UPDATE OR DELETE ON occasions
  FOR EACH ROW EXECUTE FUNCTION ohs_reject_change('never');
CREATE TRIGGER occasions_no_truncate BEFORE TRUNCATE ON occasions
  FOR EACH STATEMENT EXECUTE FUNCTION ohs_reject_truncate();

-- Back-fill: before 0.5 an exposure ended by the exit has an audit row exposure.end
-- with reason 'exit', and no path reopened an exposure.
UPDATE exposures x SET ended_by_exit = true
WHERE x.end_date IS NOT NULL
  AND EXISTS (SELECT 1 FROM audit_log a
              WHERE a.entity_id = x.id AND a.action = 'exposure.end' AND a.payload->>'reason' = 'exit');

-- ---------------------------------------------------------------- purge

-- Same as 004, plus the void tables (they reference the rows, so they go first).
CREATE OR REPLACE FUNCTION purge_expired(p_now date, p_dry_run boolean DEFAULT false)
RETURNS TABLE (employee_id uuid, personnel_no text, legal_hold boolean,
               retention_until date, exposures integer, offers integer, checks integer,
               purged boolean)
LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT e.id, e.personnel_no AS pno, e.legal_hold AS hold, retention_until(e.id) AS ru
    FROM employees e
    WHERE e.exit_date IS NOT NULL AND retention_until(e.id) < p_now
    ORDER BY e.personnel_no
    FOR UPDATE
  LOOP
    employee_id := r.id;
    personnel_no := r.pno;
    legal_hold := r.hold;
    retention_until := r.ru;
    SELECT count(*) INTO exposures FROM exposures x WHERE x.employee_id = r.id;
    SELECT count(*) INTO offers FROM offers o WHERE o.employee_id = r.id;
    SELECT count(*) INTO checks FROM checks c WHERE c.employee_id = r.id;
    purged := false;
    IF NOT r.hold AND NOT p_dry_run THEN
      PERFORM set_config('ohs.purge', 'on', true);
      DELETE FROM check_voids v USING checks c WHERE v.check_id = c.id AND c.employee_id = r.id;
      DELETE FROM offer_voids v USING offers o WHERE v.offer_id = o.id AND o.employee_id = r.id;
      DELETE FROM exposure_voids v USING exposures x WHERE v.exposure_id = x.id AND x.employee_id = r.id;
      -- One statement per table: the self-references of correction rows are checked at
      -- the end of the statement.
      DELETE FROM checks c WHERE c.employee_id = r.id;
      DELETE FROM offers o WHERE o.employee_id = r.id;
      DELETE FROM exposures x WHERE x.employee_id = r.id;
      DELETE FROM employees e WHERE e.id = r.id;
      PERFORM set_config('ohs.purge', 'off', true);
      purged := true;
    END IF;
    RETURN NEXT;
  END LOOP;
END;
$$;
