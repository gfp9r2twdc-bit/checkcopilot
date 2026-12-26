-- Gate 2C V2 PostgreSQL schema (V2 tables only; V1 tables are never touched).
-- Statements are applied one at a time with `cloudbase db execute` (ExecutePGSql).
-- Do not run as a single multi-statement batch through the CLI.

CREATE TABLE IF NOT EXISTS public.quiz_kv_v2 (
  user_key text PRIMARY KEY CHECK (user_key ~ '^quiz:progress:[0-9a-f]{64}$'),
  progress jsonb NOT NULL DEFAULT '{"v":1,"rev":0,"sessions":0,"total":0,"correct":0,"last":[],"q":{}}'::jsonb,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  user_nickname text DEFAULT '匿名用户'
);

CREATE TABLE IF NOT EXISTS public.quiz_sessions_v2 (
  session_id uuid PRIMARY KEY,
  user_key text NOT NULL REFERENCES public.quiz_kv_v2(user_key),
  status text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','completed','expired')),
  question_ids text[] NOT NULL CHECK (cardinality(question_ids) = 20 AND array_position(question_ids, NULL::text) IS NULL),
  bank_version text NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  completed_at timestamptz,
  answers jsonb,
  summary jsonb,
  CHECK (expires_at > issued_at),
  CHECK (
    (status = 'completed' AND completed_at IS NOT NULL AND answers IS NOT NULL AND summary IS NOT NULL) OR
    (status IN ('issued','expired') AND completed_at IS NULL AND answers IS NULL AND summary IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS quiz_sessions_v2_one_issued_per_user_idx
  ON public.quiz_sessions_v2(user_key) WHERE status = 'issued';

-- V2 tables are accessed only through the SECURITY DEFINER RPC functions.
ALTER TABLE public.quiz_kv_v2 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_sessions_v2 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.quiz_kv_v2 FROM PUBLIC;
REVOKE ALL ON TABLE public.quiz_sessions_v2 FROM PUBLIC;
REVOKE ALL ON TABLE public.quiz_kv_v2 FROM anon;
REVOKE ALL ON TABLE public.quiz_sessions_v2 FROM anon;
REVOKE ALL ON TABLE public.quiz_kv_v2 FROM authenticated;
REVOKE ALL ON TABLE public.quiz_sessions_v2 FROM authenticated;
REVOKE ALL ON TABLE public.quiz_kv_v2 FROM service_role;
REVOKE ALL ON TABLE public.quiz_sessions_v2 FROM service_role;
