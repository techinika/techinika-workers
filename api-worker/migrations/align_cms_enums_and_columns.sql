DO $$
DECLARE
  enum_name text;
  enum_schema text;
  allowed_statuses text[] := ARRAY['pending', 'in_review', 'interview_pending', 'technical_exam_pending', 'contract_signing_pending', 'not_proceeding', 'hired', 'started_job', 'started_internship', 'quit', 'rejected'];
  status_value text;
  constraint_name text;
BEGIN
  SELECT t.typname, n.nspname
    INTO enum_name, enum_schema
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace cn ON cn.oid = c.relnamespace
    JOIN pg_type t ON t.oid = a.atttypid
    JOIN pg_namespace n ON n.oid = t.typnamespace
   WHERE cn.nspname = 'public'
     AND c.relname = 'applications_feedback'
     AND a.attname = 'status'
     AND t.typtype = 'e'
   LIMIT 1;

  IF enum_name IS NOT NULL THEN
    FOREACH status_value IN ARRAY allowed_statuses LOOP
      EXECUTE format('ALTER TYPE %I.%I ADD VALUE IF NOT EXISTS %L', enum_schema, enum_name, status_value);
    END LOOP;
  ELSIF EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'applications_feedback'
       AND column_name = 'status'
       AND data_type IN ('text', 'character varying')
  ) THEN
    FOR constraint_name IN
      SELECT con.conname
        FROM pg_constraint con
       WHERE con.conrelid = 'public.applications_feedback'::regclass
         AND con.contype = 'c'
         AND (
           SELECT a.attnum
             FROM pg_attribute a
            WHERE a.attrelid = con.conrelid
              AND a.attname = 'status'
         ) = ANY (con.conkey)
    LOOP
      EXECUTE format('ALTER TABLE public.applications_feedback DROP CONSTRAINT %I', constraint_name);
    END LOOP;

    ALTER TABLE public.applications_feedback
      ADD CONSTRAINT applications_feedback_status_check
      CHECK (status IS NULL OR status = ANY (ARRAY['pending', 'in_review', 'interview_pending', 'technical_exam_pending', 'contract_signing_pending', 'not_proceeding', 'hired', 'started_job', 'started_internship', 'quit', 'rejected']::text[]));
  END IF;
END $$;

DO $$
DECLARE
  enum_name text;
  enum_schema text;
  allowed_roles text[] := ARRAY['creator', 'manager', 'events_manager', 'opportunities_manager', 'employee'];
  role_value text;
  constraint_name text;
BEGIN
  SELECT t.typname, n.nspname
    INTO enum_name, enum_schema
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace cn ON cn.oid = c.relnamespace
    JOIN pg_type t ON t.oid = a.atttypid
    JOIN pg_namespace n ON n.oid = t.typnamespace
   WHERE cn.nspname = 'public'
     AND c.relname = 'user_company'
     AND a.attname = 'role'
     AND t.typtype = 'e'
   LIMIT 1;

  IF enum_name IS NOT NULL THEN
    FOREACH role_value IN ARRAY allowed_roles LOOP
      EXECUTE format('ALTER TYPE %I.%I ADD VALUE IF NOT EXISTS %L', enum_schema, enum_name, role_value);
    END LOOP;
  ELSIF EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'user_company'
       AND column_name = 'role'
       AND data_type IN ('text', 'character varying')
  ) THEN
    FOR constraint_name IN
      SELECT con.conname
        FROM pg_constraint con
       WHERE con.conrelid = 'public.user_company'::regclass
         AND con.contype = 'c'
         AND (
           SELECT a.attnum
             FROM pg_attribute a
            WHERE a.attrelid = con.conrelid
              AND a.attname = 'role'
         ) = ANY (con.conkey)
    LOOP
      EXECUTE format('ALTER TABLE public.user_company DROP CONSTRAINT %I', constraint_name);
    END LOOP;

    ALTER TABLE public.user_company
      ADD CONSTRAINT user_company_role_check
      CHECK (role IS NULL OR role = ANY (ARRAY['creator', 'manager', 'events_manager', 'opportunities_manager', 'employee']::text[]));
  END IF;
END $$;

DO $$
DECLARE
  enum_name text;
  enum_schema text;
  allowed_statuses text[] := ARRAY['confirmation_pending', 'accepted', 'rejected'];
  status_value text;
  constraint_name text;
BEGIN
  SELECT t.typname, n.nspname
    INTO enum_name, enum_schema
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace cn ON cn.oid = c.relnamespace
    JOIN pg_type t ON t.oid = a.atttypid
    JOIN pg_namespace n ON n.oid = t.typnamespace
   WHERE cn.nspname = 'public'
     AND c.relname = 'user_company'
     AND a.attname = 'status'
     AND t.typtype = 'e'
   LIMIT 1;

  IF enum_name IS NOT NULL THEN
    FOREACH status_value IN ARRAY allowed_statuses LOOP
      EXECUTE format('ALTER TYPE %I.%I ADD VALUE IF NOT EXISTS %L', enum_schema, enum_name, status_value);
    END LOOP;
  ELSIF EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'user_company'
       AND column_name = 'status'
       AND data_type IN ('text', 'character varying')
  ) THEN
    IF EXISTS (SELECT 1 FROM public.user_company WHERE status = 'active') THEN
      allowed_statuses := array_append(allowed_statuses, 'active');
    END IF;

    FOR constraint_name IN
      SELECT con.conname
        FROM pg_constraint con
       WHERE con.conrelid = 'public.user_company'::regclass
         AND con.contype = 'c'
         AND (
           SELECT a.attnum
             FROM pg_attribute a
            WHERE a.attrelid = con.conrelid
              AND a.attname = 'status'
         ) = ANY (con.conkey)
    LOOP
      EXECUTE format('ALTER TABLE public.user_company DROP CONSTRAINT %I', constraint_name);
    END LOOP;

    EXECUTE format(
      'ALTER TABLE public.user_company ADD CONSTRAINT user_company_status_check CHECK (status IS NULL OR status = ANY(%L::text[]))',
      allowed_statuses
    );
  END IF;
END $$;

ALTER TABLE public.opportunities
  ADD COLUMN IF NOT EXISTS application_method text,
  ADD COLUMN IF NOT EXISTS application_type text;

ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS registration_type text;
