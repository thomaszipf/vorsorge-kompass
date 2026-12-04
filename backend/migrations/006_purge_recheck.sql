-- Review 0.5 (review R3): the purge selects the expired employees, then waits for the lock
-- on each row. A check or offer that commits while the purge waits extends the retention
-- period, but the purge used the old result and deleted the new row. Now the purge reads
-- the retention period and the legal hold again after it holds the lock (a new statement
-- sees the committed rows) and skips an employee that is no longer expired.
CREATE OR REPLACE FUNCTION purge_expired(p_now date, p_dry_run boolean DEFAULT false)
RETURNS TABLE (employee_id uuid, personnel_no text, legal_hold boolean,
               retention_until date, exposures integer, offers integer, checks integer,
               purged boolean)
LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE
  r record;
  cur record;
BEGIN
  FOR r IN
    SELECT e.id
    FROM employees e
    WHERE e.exit_date IS NOT NULL AND retention_until(e.id) < p_now
    ORDER BY e.personnel_no
    FOR UPDATE
  LOOP
    SELECT e.personnel_no AS pno, e.legal_hold AS hold, e.exit_date AS exit, retention_until(e.id) AS ru
      INTO cur FROM employees e WHERE e.id = r.id;
    IF NOT FOUND OR cur.exit IS NULL OR cur.ru >= p_now THEN
      CONTINUE;
    END IF;
    employee_id := r.id;
    personnel_no := cur.pno;
    legal_hold := cur.hold;
    retention_until := cur.ru;
    SELECT count(*) INTO exposures FROM exposures x WHERE x.employee_id = r.id;
    SELECT count(*) INTO offers FROM offers o WHERE o.employee_id = r.id;
    SELECT count(*) INTO checks FROM checks c WHERE c.employee_id = r.id;
    purged := false;
    IF NOT cur.hold AND NOT p_dry_run THEN
      PERFORM set_config('ohs.purge', 'on', true);
      DELETE FROM check_voids v USING checks c WHERE v.check_id = c.id AND c.employee_id = r.id;
      DELETE FROM offer_voids v USING offers o WHERE v.offer_id = o.id AND o.employee_id = r.id;
      DELETE FROM exposure_voids v USING exposures x WHERE v.exposure_id = x.id AND x.employee_id = r.id;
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
