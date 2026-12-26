-- Gate 2C V2 PostgreSQL RPC functions (V2 only).
-- Called by the V2 cloud function through PostgREST: POST /v1/rdb/rest/rpc/<name>
-- Each function is one atomic transaction. SECURITY DEFINER functions validate the
-- PostgREST JWT role because CloudBase PostgREST does not enforce EXECUTE grants.
-- Apply each statement separately with `cloudbase db execute`.

CREATE OR REPLACE FUNCTION public.quiz_v2_progress(p_user_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_default constant jsonb := '{"v":1,"rev":0,"sessions":0,"total":0,"correct":0,"last":[],"q":{}}'::jsonb;
  v_row public.quiz_kv_v2%ROWTYPE;
BEGIN
  IF coalesce(nullif(pg_catalog.current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'role' IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_user_key IS NULL OR p_user_key !~ '^quiz:progress:[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_user_key' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row FROM public.quiz_kv_v2 WHERE user_key = p_user_key;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'ok', 'revision', 0, 'userNickname', '', 'progress', v_default);
  END IF;
  RETURN jsonb_build_object(
    'outcome', 'ok',
    'revision', v_row.revision,
    'userNickname', coalesce(v_row.user_nickname, ''),
    'progress', v_row.progress
  );
END
$fn$;

CREATE OR REPLACE FUNCTION public.quiz_v2_start(
  p_user_key text,
  p_session_id uuid,
  p_bank_version text,
  p_question_ids jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_iso constant text := 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
  v_kv public.quiz_kv_v2%ROWTYPE;
  v_s public.quiz_sessions_v2%ROWTYPE;
  v_ids text[];
  v_count integer;
  v_distinct integer;
  v_resumed boolean := false;
BEGIN
  IF coalesce(nullif(pg_catalog.current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'role' IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_user_key IS NULL OR p_user_key !~ '^quiz:progress:[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_user_key' USING ERRCODE = '22023';
  END IF;
  IF p_bank_version IS NULL OR p_bank_version = '' THEN
    RAISE EXCEPTION 'invalid_bank_version' USING ERRCODE = '22023';
  END IF;

  IF p_session_id IS NOT NULL THEN
    SELECT * INTO v_kv FROM public.quiz_kv_v2 WHERE user_key = p_user_key FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'error', 'code', 'session_not_found');
    END IF;
    SELECT * INTO v_s FROM public.quiz_sessions_v2
      WHERE user_key = p_user_key AND session_id = p_session_id FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'error', 'code', 'session_not_found');
    END IF;
    IF v_s.status = 'completed' THEN
      RETURN jsonb_build_object('outcome', 'error', 'code', 'session_already_completed');
    END IF;
    IF v_s.status = 'expired' OR (v_s.status = 'issued' AND v_s.expires_at <= now()) THEN
      IF v_s.status = 'issued' THEN
        UPDATE public.quiz_sessions_v2 SET status = 'expired'
          WHERE session_id = v_s.session_id AND user_key = p_user_key AND status = 'issued';
        IF NOT FOUND THEN
          RAISE EXCEPTION 'session_expire_failure';
        END IF;
      END IF;
      RETURN jsonb_build_object('outcome', 'error', 'code', 'session_expired');
    END IF;
    IF v_s.bank_version IS DISTINCT FROM p_bank_version THEN
      RETURN jsonb_build_object('outcome', 'error', 'code', 'session_bank_outdated');
    END IF;
    RETURN jsonb_build_object(
      'outcome', 'ok',
      'sessionId', v_s.session_id,
      'bankVersion', v_s.bank_version,
      'revision', v_kv.revision,
      'resumed', true,
      'expiresAt', to_char(v_s.expires_at AT TIME ZONE 'UTC', v_iso),
      'userNickname', coalesce(v_kv.user_nickname, ''),
      'progress', v_kv.progress,
      'questionIds', to_jsonb(v_s.question_ids)
    );
  END IF;

  INSERT INTO public.quiz_kv_v2(user_key) VALUES (p_user_key) ON CONFLICT (user_key) DO NOTHING;
  SELECT * INTO v_kv FROM public.quiz_kv_v2 WHERE user_key = p_user_key FOR UPDATE;

  UPDATE public.quiz_sessions_v2 SET status = 'expired'
    WHERE user_key = p_user_key AND status = 'issued' AND expires_at <= now();

  SELECT * INTO v_s FROM public.quiz_sessions_v2
    WHERE user_key = p_user_key AND status = 'issued' FOR UPDATE;
  IF FOUND THEN
    IF v_s.bank_version IS DISTINCT FROM p_bank_version THEN
      UPDATE public.quiz_sessions_v2 SET status = 'expired'
        WHERE session_id = v_s.session_id AND user_key = p_user_key AND status = 'issued';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'session_expire_failure';
      END IF;
    ELSE
      v_resumed := true;
      RETURN jsonb_build_object(
        'outcome', 'ok',
        'sessionId', v_s.session_id,
        'bankVersion', v_s.bank_version,
        'revision', v_kv.revision,
        'resumed', v_resumed,
        'expiresAt', to_char(v_s.expires_at AT TIME ZONE 'UTC', v_iso),
        'userNickname', coalesce(v_kv.user_nickname, ''),
        'progress', v_kv.progress,
        'questionIds', to_jsonb(v_s.question_ids)
      );
    END IF;
  END IF;

  IF p_question_ids IS NULL OR jsonb_typeof(p_question_ids) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('outcome', 'need_questions', 'progress', v_kv.progress);
  END IF;
  IF jsonb_array_length(p_question_ids) <> 20 THEN
    RETURN jsonb_build_object('outcome', 'need_questions', 'progress', v_kv.progress);
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_question_ids) e WHERE jsonb_typeof(e) IS DISTINCT FROM 'string') THEN
    RAISE EXCEPTION 'invalid_question_ids' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(t.elem ORDER BY t.ord), count(*), count(DISTINCT t.elem)
    INTO v_ids, v_count, v_distinct
    FROM jsonb_array_elements_text(p_question_ids) WITH ORDINALITY AS t(elem, ord);
  IF v_count <> 20 OR v_distinct <> 20 THEN
    RAISE EXCEPTION 'invalid_question_ids' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_ids) AS id WHERE id !~ '^[A-Za-z0-9_-]{1,64}$') THEN
    RAISE EXCEPTION 'invalid_question_ids' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.quiz_sessions_v2(session_id, user_key, status, question_ids, bank_version, expires_at)
  VALUES (gen_random_uuid(), p_user_key, 'issued', v_ids, p_bank_version, now() + interval '7 days')
  RETURNING * INTO v_s;

  RETURN jsonb_build_object(
    'outcome', 'ok',
    'sessionId', v_s.session_id,
    'bankVersion', v_s.bank_version,
    'revision', v_kv.revision,
    'resumed', false,
    'expiresAt', to_char(v_s.expires_at AT TIME ZONE 'UTC', v_iso),
    'userNickname', coalesce(v_kv.user_nickname, ''),
    'progress', v_kv.progress,
    'questionIds', to_jsonb(v_s.question_ids)
  );
END
$fn$;

CREATE OR REPLACE FUNCTION public.quiz_v2_complete(
  p_user_key text,
  p_session_id uuid,
  p_bank_version text,
  p_revision bigint,
  p_answers jsonb,
  p_graded jsonb,
  p_grade_error text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_iso constant text := 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
  v_default constant jsonb := '{"v":1,"rev":0,"sessions":0,"total":0,"correct":0,"last":[],"q":{}}'::jsonb;
  v_kv public.quiz_kv_v2%ROWTYPE;
  v_s public.quiz_sessions_v2%ROWTYPE;
  v_a jsonb;
  v_g jsonb;
  v_i integer;
  v_keys integer;
  v_same boolean := true;
  v_p jsonb;
  v_q jsonb;
  v_prev jsonb;
  v_prev_c integer;
  v_prev_w integer;
  v_prev_s integer;
  v_n integer := 0;
  v_last jsonb;
  v_summary jsonb;
  v_completed_at timestamptz;
  v_newrev bigint;
BEGIN
  IF coalesce(nullif(pg_catalog.current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'role' IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_user_key IS NULL OR p_user_key !~ '^quiz:progress:[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_user_key' USING ERRCODE = '22023';
  END IF;
  IF p_bank_version IS NULL OR p_bank_version = '' THEN
    RAISE EXCEPTION 'invalid_bank_version' USING ERRCODE = '22023';
  END IF;
  IF p_revision IS NULL OR p_revision < 0 THEN
    RAISE EXCEPTION 'invalid_revision' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_kv FROM public.quiz_kv_v2 WHERE user_key = p_user_key FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'error', 'code', 'session_not_found');
  END IF;
  SELECT * INTO v_s FROM public.quiz_sessions_v2
    WHERE user_key = p_user_key AND session_id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'error', 'code', 'session_not_found');
  END IF;

  IF p_answers IS NULL OR jsonb_typeof(p_answers) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('outcome', 'error', 'code', 'invalid_answers');
  END IF;
  IF jsonb_array_length(p_answers) <> 20 OR cardinality(v_s.question_ids) <> 20 THEN
    RETURN jsonb_build_object('outcome', 'error', 'code', 'invalid_answers');
  END IF;
  FOR v_i IN 0..19 LOOP
    v_a := p_answers -> v_i;
    IF v_a IS NULL OR jsonb_typeof(v_a) IS DISTINCT FROM 'object' THEN
      RETURN jsonb_build_object('outcome', 'error', 'code', 'invalid_answers');
    END IF;
    SELECT count(*) INTO v_keys FROM jsonb_object_keys(v_a);
    IF v_keys <> 2 OR NOT (v_a ? 'qid') OR NOT (v_a ? 'selected')
       OR jsonb_typeof(v_a -> 'qid') IS DISTINCT FROM 'string'
       OR (v_a ->> 'qid') IS DISTINCT FROM v_s.question_ids[v_i + 1] THEN
      RETURN jsonb_build_object('outcome', 'error', 'code', 'invalid_answers');
    END IF;
  END LOOP;

  IF v_s.status = 'completed' THEN
    IF v_s.answers IS NULL OR jsonb_typeof(v_s.answers) IS DISTINCT FROM 'array' THEN
      RETURN jsonb_build_object('outcome', 'error', 'code', 'session_already_completed');
    END IF;
    IF jsonb_array_length(v_s.answers) <> 20 THEN
      RETURN jsonb_build_object('outcome', 'error', 'code', 'session_already_completed');
    END IF;
    FOR v_i IN 0..19 LOOP
      IF (p_answers -> v_i -> 'qid') IS DISTINCT FROM (v_s.answers -> v_i -> 'qid')
         OR (p_answers -> v_i -> 'selected') IS DISTINCT FROM (v_s.answers -> v_i -> 'selected') THEN
        v_same := false;
        EXIT;
      END IF;
    END LOOP;
    IF NOT v_same THEN
      RETURN jsonb_build_object('outcome', 'error', 'code', 'session_already_completed');
    END IF;
    RETURN jsonb_build_object(
      'outcome', 'ok',
      'sessionId', v_s.session_id,
      'bankVersion', v_s.bank_version,
      'revision', v_kv.revision,
      'previousRevision', v_kv.revision,
      'idempotentReplay', true,
      'completedAt', to_char(v_s.completed_at AT TIME ZONE 'UTC', v_iso),
      'userNickname', coalesce(v_kv.user_nickname, ''),
      'summary', v_s.summary,
      'progress', v_kv.progress
    );
  END IF;

  IF p_grade_error IS NOT NULL THEN
    IF p_grade_error NOT IN ('invalid_answers', 'invalid_answer_option') THEN
      RAISE EXCEPTION 'invalid_grade_error' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_build_object('outcome', 'error', 'code', p_grade_error);
  END IF;

  IF p_graded IS NULL OR jsonb_typeof(p_graded) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'graded_payload_invalid' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_graded) <> 20 THEN
    RAISE EXCEPTION 'graded_payload_invalid' USING ERRCODE = '22023';
  END IF;

  IF v_s.status = 'expired' OR (v_s.status = 'issued' AND v_s.expires_at <= now()) THEN
    IF v_s.status = 'issued' THEN
      UPDATE public.quiz_sessions_v2 SET status = 'expired'
        WHERE session_id = v_s.session_id AND user_key = p_user_key AND status = 'issued';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'session_expire_failure';
      END IF;
    END IF;
    RETURN jsonb_build_object('outcome', 'error', 'code', 'session_expired');
  END IF;
  IF v_s.bank_version IS DISTINCT FROM p_bank_version THEN
    RETURN jsonb_build_object('outcome', 'error', 'code', 'session_bank_outdated');
  END IF;
  IF v_kv.revision IS DISTINCT FROM p_revision THEN
    RETURN jsonb_build_object('outcome', 'error', 'code', 'revision_conflict', 'currentRevision', v_kv.revision);
  END IF;

  v_p := coalesce(v_kv.progress, v_default);
  v_q := coalesce(v_p -> 'q', '{}'::jsonb);
  FOR v_i IN 0..19 LOOP
    v_g := p_graded -> v_i;
    IF v_g IS NULL OR jsonb_typeof(v_g) IS DISTINCT FROM 'object'
       OR jsonb_typeof(v_g -> 'correct') IS DISTINCT FROM 'boolean'
       OR (v_g ->> 'qid') IS DISTINCT FROM v_s.question_ids[v_i + 1]
       OR (v_g ->> 'selected') IS DISTINCT FROM (p_answers -> v_i ->> 'selected') THEN
      RAISE EXCEPTION 'graded_payload_invalid' USING ERRCODE = '22023';
    END IF;
    v_prev := coalesce(v_q -> (v_g ->> 'qid'), '[0,0,0]'::jsonb);
    v_prev_c := coalesce((v_prev ->> 0)::integer, 0);
    v_prev_w := coalesce((v_prev ->> 1)::integer, 0);
    v_prev_s := coalesce((v_prev ->> 2)::integer, 0);
    IF (v_g ->> 'correct')::boolean THEN
      v_prev_c := v_prev_c + 1;
      v_prev_s := v_prev_s + 1;
      v_n := v_n + 1;
    ELSE
      v_prev_w := v_prev_w + 1;
      v_prev_s := 0;
    END IF;
    v_q := jsonb_set(v_q, ARRAY[v_g ->> 'qid'], jsonb_build_array(v_prev_c, v_prev_w, v_prev_s), true);
  END LOOP;

  SELECT coalesce(jsonb_agg(t.a ->> 'qid' ORDER BY t.ord), '[]'::jsonb)
    INTO v_last
    FROM jsonb_array_elements(p_answers) WITH ORDINALITY AS t(a, ord);

  v_p := jsonb_set(v_p, '{q}', v_q, true);
  v_p := jsonb_set(v_p, '{sessions}', to_jsonb(coalesce((v_p ->> 'sessions')::integer, 0) + 1), true);
  v_p := jsonb_set(v_p, '{total}', to_jsonb(coalesce((v_p ->> 'total')::integer, 0) + 20), true);
  v_p := jsonb_set(v_p, '{correct}', to_jsonb(coalesce((v_p ->> 'correct')::integer, 0) + v_n), true);
  v_p := jsonb_set(v_p, '{last}', v_last, true);
  v_newrev := p_revision + 1;
  v_p := jsonb_set(v_p, '{rev}', to_jsonb(v_newrev), true);
  v_p := jsonb_set(v_p, '{v}', '1'::jsonb, true);
  v_summary := jsonb_build_object('total', 20, 'correct', v_n, 'percent', v_n * 5);

  UPDATE public.quiz_kv_v2
    SET progress = v_p, revision = v_newrev, updated_at = now()
    WHERE user_key = p_user_key AND revision = p_revision;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cas_failure';
  END IF;

  UPDATE public.quiz_sessions_v2
    SET status = 'completed', completed_at = now(), answers = p_graded, summary = v_summary
    WHERE session_id = v_s.session_id AND user_key = p_user_key AND status = 'issued'
    RETURNING completed_at INTO v_completed_at;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'session_update_failure';
  END IF;

  RETURN jsonb_build_object(
    'outcome', 'ok',
    'sessionId', v_s.session_id,
    'bankVersion', p_bank_version,
    'revision', v_newrev,
    'previousRevision', p_revision,
    'idempotentReplay', false,
    'completedAt', to_char(v_completed_at AT TIME ZONE 'UTC', v_iso),
    'userNickname', coalesce(v_kv.user_nickname, ''),
    'summary', v_summary,
    'progress', v_p
  );
END
$fn$;

REVOKE ALL ON FUNCTION public.quiz_v2_progress(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.quiz_v2_start(text, uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.quiz_v2_complete(text, uuid, text, bigint, jsonb, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.quiz_v2_progress(text) FROM anon;
REVOKE ALL ON FUNCTION public.quiz_v2_start(text, uuid, text, jsonb) FROM anon;
REVOKE ALL ON FUNCTION public.quiz_v2_complete(text, uuid, text, bigint, jsonb, jsonb, text) FROM anon;
REVOKE ALL ON FUNCTION public.quiz_v2_progress(text) FROM authenticated;
REVOKE ALL ON FUNCTION public.quiz_v2_start(text, uuid, text, jsonb) FROM authenticated;
REVOKE ALL ON FUNCTION public.quiz_v2_complete(text, uuid, text, bigint, jsonb, jsonb, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.quiz_v2_progress(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.quiz_v2_start(text, uuid, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.quiz_v2_complete(text, uuid, text, bigint, jsonb, jsonb, text) TO service_role;
