-- Append-only protection (spec section 2).
-- checks and offers: no UPDATE ever; DELETE only inside purge_expired(), which sets the
-- transaction-local session variable ohs.purge = 'on'.
-- audit_log: no UPDATE and no DELETE at all; the audit log is never purged (section 6).

CREATE FUNCTION ohs_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND TG_ARGV[0] = 'purgeable'
     AND coalesce(current_setting('ohs.purge', true), 'off') = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'append-only table %: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE FUNCTION ohs_reject_truncate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append-only table %: TRUNCATE is not allowed', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER checks_append_only BEFORE UPDATE OR DELETE ON checks
  FOR EACH ROW EXECUTE FUNCTION ohs_reject_change('purgeable');
CREATE TRIGGER checks_no_truncate BEFORE TRUNCATE ON checks
  FOR EACH STATEMENT EXECUTE FUNCTION ohs_reject_truncate();

CREATE TRIGGER offers_append_only BEFORE UPDATE OR DELETE ON offers
  FOR EACH ROW EXECUTE FUNCTION ohs_reject_change('purgeable');
CREATE TRIGGER offers_no_truncate BEFORE TRUNCATE ON offers
  FOR EACH STATEMENT EXECUTE FUNCTION ohs_reject_truncate();

CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION ohs_reject_change('never');
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION ohs_reject_truncate();
