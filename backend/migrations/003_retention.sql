-- Retention (spec section 6).
-- retention_until = max(exit_date, last check, last offer) + max(retention_years of the
-- employee's occasions, default_retention_years). NULL while the employee has no exit date
-- (an employee without exit date is never expired).

CREATE FUNCTION retention_until(p_employee uuid) RETURNS date
LANGUAGE sql STABLE AS $$
  WITH e AS (
    SELECT id, exit_date FROM employees WHERE id = p_employee
  ),
  base AS (
    SELECT greatest(
      e.exit_date,
      (SELECT max(performed_on) FROM checks WHERE employee_id = e.id),
      (SELECT max(offered_on) FROM offers WHERE employee_id = e.id),
      (SELECT max(responded_on) FROM offers WHERE employee_id = e.id)
    ) AS d
    FROM e WHERE e.exit_date IS NOT NULL
  ),
  yrs AS (
    SELECT greatest(
      (SELECT (value #>> '{}')::int FROM settings WHERE key = 'default_retention_years'),
      (SELECT max(o.retention_years) FROM occasions o WHERE o.id IN (
         SELECT occasion_id FROM exposures WHERE employee_id = p_employee
         UNION SELECT occasion_id FROM checks WHERE employee_id = p_employee
         UNION SELECT occasion_id FROM offers WHERE employee_id = p_employee)),
      15
    ) AS y
  )
  SELECT (base.d + make_interval(years => yrs.y))::date FROM base, yrs;
$$;

-- Deletes all records of expired employees without legal hold. The audit log is kept.
-- Returns one row per expired employee; purged = false for those under legal hold or in
-- a dry run. The caller writes the audit rows in the same transaction.
CREATE FUNCTION purge_expired(p_now date, p_dry_run boolean DEFAULT false)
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
      PERFORM set_config('ohs.purge', 'off', true);
      DELETE FROM exposures x WHERE x.employee_id = r.id;
      DELETE FROM employees e WHERE e.id = r.id;
      purged := true;
    END IF;
    RETURN NEXT;
  END LOOP;
END;
$$;
