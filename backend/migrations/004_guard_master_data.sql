-- Guarded writes for employees and exposures (spec section 2).
-- employees: UPDATE only of department, exit_date, legal_hold. exposures: UPDATE only of
-- end_date. DELETE only inside purge_expired() (ohs.purge = 'on'). No TRUNCATE.
-- The ohs.purge flag guards against mistakes. It is not a barrier against a database
-- owner; GET /api/audit/verify compares the rows with the audit log and finds tampering.

CREATE FUNCTION ohs_guard_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bad text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF coalesce(current_setting('ohs.purge', true), 'off') = 'on' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'guarded table %: DELETE is not allowed', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation';
  END IF;
  -- TG_ARGV lists the columns that the API may change.
  SELECT string_agg(n.key, ', ' ORDER BY n.key) INTO bad
  FROM jsonb_each(to_jsonb(NEW)) n
  WHERE NOT (n.key = ANY (TG_ARGV))
    AND n.value IS DISTINCT FROM (to_jsonb(OLD) -> n.key);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'guarded table %: UPDATE of % is not allowed', TG_TABLE_NAME, bad
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER employees_guard BEFORE UPDATE OR DELETE ON employees
  FOR EACH ROW EXECUTE FUNCTION ohs_guard_change('department', 'exit_date', 'legal_hold');
CREATE TRIGGER employees_no_truncate BEFORE TRUNCATE ON employees
  FOR EACH STATEMENT EXECUTE FUNCTION ohs_reject_truncate();

CREATE TRIGGER exposures_guard BEFORE UPDATE OR DELETE ON exposures
  FOR EACH ROW EXECUTE FUNCTION ohs_guard_change('end_date');
CREATE TRIGGER exposures_no_truncate BEFORE TRUNCATE ON exposures
  FOR EACH STATEMENT EXECUTE FUNCTION ohs_reject_truncate();

-- Same function as in 003, but ohs.purge now stays on for all four deletes.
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
