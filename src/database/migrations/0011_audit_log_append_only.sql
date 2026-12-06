-- The audit log is append-only. Rows can be added; they cannot be changed or removed, by the
-- application or by a mistaken script. Two exceptions:
--   * deleting a user sets audit_logs.user_id to NULL (the FK's ON DELETE SET NULL); that
--     update is allowed only when nothing else in the row changes;
--   * a database whose setting canteen.allow_audit_purge is 'on' — only the integration-test
--     database sets it (src/database/test-global-setup.ts), so tests can clean up after
--     themselves. Never set it on a real database.
CREATE OR REPLACE FUNCTION audit_logs_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('canteen.allow_audit_purge', true), '') = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.user_id IS NULL
     AND (to_jsonb(NEW) - 'user_id') = (to_jsonb(OLD) - 'user_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS audit_logs_append_only ON "audit_logs";--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION audit_logs_append_only();--> statement-breakpoint
-- TRUNCATE bypasses row triggers, so it is refused separately.
CREATE OR REPLACE FUNCTION audit_logs_no_truncate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('canteen.allow_audit_purge', true), '') = 'on' THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only (TRUNCATE refused)' USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS audit_logs_no_truncate ON "audit_logs";--> statement-breakpoint
CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON "audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_no_truncate();
