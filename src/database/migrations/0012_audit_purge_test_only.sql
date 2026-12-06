-- Tightens 0011: canteen.allow_audit_purge is a setting any session can SET, so on its own it
-- was a one-line way around the append-only rule. The purge now also requires the database's
-- own name to contain "test" — a property no session can change — so on a real database the
-- audit log cannot be changed or emptied by any statement, whatever is SET.
CREATE OR REPLACE FUNCTION audit_logs_purge_allowed() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT current_database() ILIKE '%test%'
     AND coalesce(current_setting('canteen.allow_audit_purge', true), '') = 'on'
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_logs_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF audit_logs_purge_allowed() THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.user_id IS NULL
     AND (to_jsonb(NEW) - 'user_id') = (to_jsonb(OLD) - 'user_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_logs_no_truncate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF audit_logs_purge_allowed() THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only (TRUNCATE refused)' USING ERRCODE = 'insufficient_privilege';
END;
$$;
