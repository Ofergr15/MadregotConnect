-- DRAFT, NOT RUN. Joining a second account of one person into the one with their history, and the way back for 30 days
-- (switch `native_mgmt_account_join`, default off; lib/admin/account-join-server.ts, docs/native-contracts/account-join.md).
-- After supabase/drafts/signup_twins.NOT-RUN.sql. Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice.
-- No existing column or row changes; `athletes` gets one trigger, which acts only on a sleeping account. Before it, with the switch on: the two are shown, and joining answers 503 `unavailable`.
--
-- Why not merge_athlete_rows (097): that one DELETES the second row and the runs both have, refuses a real address, and has no way back.
-- Here NOTHING IS DELETED. The second account goes to sleep (status 'removed', with no leaving date: nobody left the club) and keeps
-- whatever was not moved. Details that were asked for, and a connection the first account lacks, CHANGE PLACES between the two rows, so the way
-- back is the same change again and no copy of an address, a number or a credential is kept anywhere.
--
-- join_accounts:       p_other may be NULL: then the second sign-up is only a form (p_request) with no account behind it.
-- undo_account_join:   30 days, and only while what changed places is still what it was. Runs that came after the joining stay with the first account.
-- Both: one transaction, both rows locked. Who may ask, and for whom, is decided by the server route: EXECUTE is for the service role alone.
-- Verify:  SELECT to_regclass('public.account_joins'), to_regprocedure('public.undo_account_join(uuid,uuid)');
-- Way back: the switch off. Undo the joins that should not stay, and only then drop the trigger, the functions and the table.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.account_joins (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kept_id     uuid NOT NULL REFERENCES public.athletes(id) ON DELETE CASCADE,
  other_id    uuid REFERENCES public.athletes(id) ON DELETE CASCADE,
  request_id  uuid REFERENCES public.signup_requests(id) ON DELETE SET NULL,
  verdict     text NOT NULL CHECK (verdict IN ('different', 'joined')),
  -- What changed places: email, phone, strava, garmin, apple.
  swapped     text[] NOT NULL DEFAULT '{}',
  -- {"<table>": ["<row id>", …]}: what moved. Ids only.
  moved       jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- The state words of the two rows and of the forms before it. No personal details.
  before      jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Of what changed places, as it was right after: the way back is refused when it is not that any more.
  seal        text,
  decided_by  uuid REFERENCES public.athletes(id) ON DELETE SET NULL,
  decided_at  timestamptz NOT NULL DEFAULT now(),
  undone_at   timestamptz,
  undone_by   uuid REFERENCES public.athletes(id) ON DELETE SET NULL,
  CHECK (kept_id IS DISTINCT FROM other_id),
  CHECK (verdict = 'different' OR other_id IS NOT NULL OR request_id IS NOT NULL)
);
-- An account sleeps once, and there is one open answer for a pair.
CREATE UNIQUE INDEX IF NOT EXISTS account_joins_other_uidx ON public.account_joins (other_id) WHERE undone_at IS NULL AND verdict = 'joined';
CREATE UNIQUE INDEX IF NOT EXISTS account_joins_request_uidx ON public.account_joins (request_id) WHERE undone_at IS NULL AND verdict = 'joined';
CREATE INDEX IF NOT EXISTS account_joins_kept_idx ON public.account_joins (kept_id) WHERE undone_at IS NULL;

ALTER TABLE public.account_joins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_joins FROM PUBLIC, anon, authenticated;

-- What changed places, of both rows and the form. Salted with the record's own id, so the value says nothing by itself.
CREATE OR REPLACE FUNCTION public.account_join_seal(p_id uuid, p_kept uuid, p_other uuid, p_request uuid, p_swapped text[]) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT md5(p_id::text || coalesce(string_agg(part, '|' ORDER BY part), '')) FROM (
    SELECT a.id::text
      || CASE WHEN 'email'  = ANY(p_swapped) THEN ':e' || coalesce(a.email, '') ELSE '' END
      || CASE WHEN 'phone'  = ANY(p_swapped) THEN ':p' || coalesce(a.phone, '') ELSE '' END
      || CASE WHEN 'strava' = ANY(p_swapped) THEN ':s' || coalesce(a.strava_athlete_id::text, '') ELSE '' END
      || CASE WHEN 'garmin' = ANY(p_swapped) THEN ':g' || (a.garmin_auth IS NOT NULL)::text ELSE '' END
      || CASE WHEN 'apple'  = ANY(p_swapped) THEN ':a' || coalesce(a.apple_sub, '') ELSE '' END AS part
      FROM athletes a WHERE a.id IN (p_kept, p_other)
    UNION ALL
    SELECT r.id::text || ':e' || coalesce(r.email, '') FROM signup_requests r WHERE r.id = p_request AND p_other IS NULL AND 'email' = ANY(p_swapped)
  ) s
$$;

-- The details of the two rows change places. The same call again puts them back.
CREATE OR REPLACE FUNCTION public.account_join_swap(p_kept uuid, p_other uuid, p_request uuid, p_swapped text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE k athletes; o athletes; req_email text;
BEGIN
  SELECT * INTO k FROM athletes WHERE id = p_kept;
  IF p_other IS NULL THEN
    IF 'email' = ANY(p_swapped) THEN
      SELECT email INTO req_email FROM signup_requests WHERE id = p_request;
      UPDATE signup_requests SET email = k.email WHERE id = p_request;
      UPDATE athletes SET email = req_email WHERE id = p_kept;
    END IF;
    RETURN;
  END IF;
  SELECT * INTO o FROM athletes WHERE id = p_other;
  -- The unique ones are let go of first.
  UPDATE athletes SET
      email             = CASE WHEN 'email'  = ANY(p_swapped) THEN 'joining+' || id || '@invalid' ELSE email END,
      strava_athlete_id = CASE WHEN 'strava' = ANY(p_swapped) THEN NULL ELSE strava_athlete_id END,
      apple_sub         = CASE WHEN 'apple'  = ANY(p_swapped) THEN NULL ELSE apple_sub END
    WHERE id = p_other;
  UPDATE athletes SET
      email = CASE WHEN 'email' = ANY(p_swapped) THEN o.email ELSE email END,
      phone = CASE WHEN 'phone' = ANY(p_swapped) THEN o.phone ELSE phone END,
      apple_sub = CASE WHEN 'apple' = ANY(p_swapped) THEN o.apple_sub ELSE apple_sub END,
      strava_athlete_id     = CASE WHEN 'strava' = ANY(p_swapped) THEN o.strava_athlete_id     ELSE strava_athlete_id END,
      strava_auth           = CASE WHEN 'strava' = ANY(p_swapped) THEN o.strava_auth           ELSE strava_auth END,
      strava_enabled        = CASE WHEN 'strava' = ANY(p_swapped) THEN o.strava_enabled        ELSE strava_enabled END,
      strava_connected_at   = CASE WHEN 'strava' = ANY(p_swapped) THEN o.strava_connected_at   ELSE strava_connected_at END,
      strava_last_sync_at   = CASE WHEN 'strava' = ANY(p_swapped) THEN o.strava_last_sync_at   ELSE strava_last_sync_at END,
      strava_auth_failed_at = CASE WHEN 'strava' = ANY(p_swapped) THEN o.strava_auth_failed_at ELSE strava_auth_failed_at END,
      garmin_auth           = CASE WHEN 'garmin' = ANY(p_swapped) THEN o.garmin_auth           ELSE garmin_auth END,
      garmin_authed_at      = CASE WHEN 'garmin' = ANY(p_swapped) THEN o.garmin_authed_at      ELSE garmin_authed_at END,
      garmin_connected_at   = CASE WHEN 'garmin' = ANY(p_swapped) THEN o.garmin_connected_at   ELSE garmin_connected_at END,
      garmin_connected_via  = CASE WHEN 'garmin' = ANY(p_swapped) THEN o.garmin_connected_via  ELSE garmin_connected_via END,
      garmin_last_sync_at   = CASE WHEN 'garmin' = ANY(p_swapped) THEN o.garmin_last_sync_at   ELSE garmin_last_sync_at END,
      garmin_auth_failed_at = CASE WHEN 'garmin' = ANY(p_swapped) THEN o.garmin_auth_failed_at ELSE garmin_auth_failed_at END
    WHERE id = p_kept;
  UPDATE athletes SET
      email = CASE WHEN 'email' = ANY(p_swapped) THEN k.email ELSE email END,
      phone = CASE WHEN 'phone' = ANY(p_swapped) THEN k.phone ELSE phone END,
      apple_sub = CASE WHEN 'apple' = ANY(p_swapped) THEN k.apple_sub ELSE apple_sub END,
      strava_athlete_id     = CASE WHEN 'strava' = ANY(p_swapped) THEN k.strava_athlete_id     ELSE strava_athlete_id END,
      strava_auth           = CASE WHEN 'strava' = ANY(p_swapped) THEN k.strava_auth           ELSE strava_auth END,
      strava_enabled        = CASE WHEN 'strava' = ANY(p_swapped) THEN k.strava_enabled        ELSE strava_enabled END,
      strava_connected_at   = CASE WHEN 'strava' = ANY(p_swapped) THEN k.strava_connected_at   ELSE strava_connected_at END,
      strava_last_sync_at   = CASE WHEN 'strava' = ANY(p_swapped) THEN k.strava_last_sync_at   ELSE strava_last_sync_at END,
      strava_auth_failed_at = CASE WHEN 'strava' = ANY(p_swapped) THEN k.strava_auth_failed_at ELSE strava_auth_failed_at END,
      garmin_auth           = CASE WHEN 'garmin' = ANY(p_swapped) THEN k.garmin_auth           ELSE garmin_auth END,
      garmin_authed_at      = CASE WHEN 'garmin' = ANY(p_swapped) THEN k.garmin_authed_at      ELSE garmin_authed_at END,
      garmin_connected_at   = CASE WHEN 'garmin' = ANY(p_swapped) THEN k.garmin_connected_at   ELSE garmin_connected_at END,
      garmin_connected_via  = CASE WHEN 'garmin' = ANY(p_swapped) THEN k.garmin_connected_via  ELSE garmin_connected_via END,
      garmin_last_sync_at   = CASE WHEN 'garmin' = ANY(p_swapped) THEN k.garmin_last_sync_at   ELSE garmin_last_sync_at END,
      garmin_auth_failed_at = CASE WHEN 'garmin' = ANY(p_swapped) THEN k.garmin_auth_failed_at ELSE garmin_auth_failed_at END
    WHERE id = p_other;
END $$;

-- A sleeping account comes back only by undoing the join: "bring back" on any screen would leave two accounts with each other's details.
CREATE OR REPLACE FUNCTION public.account_join_stays_asleep() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM account_joins WHERE other_id = NEW.id AND verdict = 'joined' AND undone_at IS NULL) THEN
    RAISE EXCEPTION 'account_joined: undo the join instead';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_join_asleep ON public.athletes;
CREATE TRIGGER account_join_asleep BEFORE UPDATE OF status ON public.athletes
  FOR EACH ROW WHEN (OLD.status::text = 'removed' AND NEW.status::text <> 'removed') EXECUTE FUNCTION public.account_join_stays_asleep();

CREATE OR REPLACE FUNCTION public.join_accounts(p_kept uuid, p_other uuid, p_request uuid, p_swapped text[], p_by uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  k athletes; o athletes; r signup_requests;
  new_id uuid := gen_random_uuid();
  twins uuid[] := '{}'; twin_garmin bigint[] := '{}';
  t record; ids uuid[]; row_id uuid; done uuid[]; skip text; has_it boolean;
  journal jsonb := '{}'::jsonb; was jsonb; forms jsonb := '[]'::jsonb; f record; runs int := 0;
BEGIN
  IF p_kept IS NULL OR (p_other IS NULL AND p_request IS NULL) OR p_kept = p_other
     OR NOT (coalesce(p_swapped, '{}') <@ ARRAY['email','phone','strava','garmin','apple']) THEN
    RAISE EXCEPTION 'join_accounts: bad request';
  END IF;
  -- Always in the same order, so two presses at one moment wait for each other.
  PERFORM 1 FROM athletes WHERE id IN (p_kept, p_other) ORDER BY id FOR UPDATE;
  SELECT * INTO k FROM athletes WHERE id = p_kept;
  IF k.id IS NULL OR k.status::text <> 'active' OR k.approved IS NOT TRUE THEN RETURN jsonb_build_object('refused', 'changed'); END IF;
  -- A joined account is not joined into a third one.
  IF EXISTS (SELECT 1 FROM account_joins WHERE undone_at IS NULL AND verdict = 'joined' AND (other_id = p_kept OR kept_id = p_other)) THEN
    RETURN jsonb_build_object('refused', 'by_hand');
  END IF;

  IF p_other IS NOT NULL THEN
    SELECT * INTO o FROM athletes WHERE id = p_other;
    IF o.id IS NULL OR o.status::text = 'removed' THEN RETURN jsonb_build_object('refused', 'changed'); END IF;
    -- The last guard, whatever the caller believes: an account with any right is never the one that sleeps.
    IF o.is_super_user IS TRUE OR o.is_approver IS TRUE OR coalesce(o.role::text, 'runner') <> 'runner' OR coalesce(array_length(o.extra_roles, 1), 0) > 0 THEN
      RETURN jsonb_build_object('refused', 'by_hand');
    END IF;
    -- A connection that both have cannot change places, and one that stays on a sleeping row would still be read by the sync.
    IF (o.garmin_auth IS NOT NULL AND NOT ('garmin' = ANY(p_swapped))) OR (o.strava_auth IS NOT NULL AND NOT ('strava' = ANY(p_swapped)))
       OR ('garmin' = ANY(p_swapped) AND k.garmin_auth IS NOT NULL)
       OR ('strava' = ANY(p_swapped) AND (k.strava_auth IS NOT NULL OR k.strava_athlete_id IS NOT NULL))
       OR ('apple'  = ANY(p_swapped) AND k.apple_sub IS NOT NULL) THEN
      RETURN jsonb_build_object('refused', 'by_hand');
    END IF;
    was := jsonb_build_object('other_status', o.status::text, 'kept_source', k.data_source, 'other_source', o.data_source);

    -- The same run in both (imported twice) stays with the sleeping account, with everything that hangs on it.
    SELECT coalesce(array_agg(a.id), '{}'), coalesce(array_agg(a.garmin_activity_id) FILTER (WHERE a.garmin_activity_id IS NOT NULL), '{}') INTO twins, twin_garmin
      FROM athlete_activities a
     WHERE a.athlete_id = p_other AND EXISTS (
       SELECT 1 FROM athlete_activities b WHERE b.athlete_id = p_kept AND (
         (a.strava_activity_id IS NOT NULL AND b.strava_activity_id = a.strava_activity_id)
         OR (a.start_time IS NOT NULL AND b.start_time IS NOT NULL AND abs(extract(epoch FROM (b.start_time - a.start_time))) <= 300)));

    -- Their running and what they said and answered, and the phones that get their notifications. A list, on purpose: consents, passwords,
    -- sign-ins, coaches, payments, plans and the academy's records stay where they are. What the kept account has already, stays too.
    FOR t IN SELECT * FROM (VALUES
        ('athlete_activities','athlete_id'), ('shoes','athlete_id'), ('feed_items','author_athlete_id'), ('feed_comments','athlete_id'), ('feed_likes','athlete_id'),
        ('activity_kudos','athlete_id'), ('activity_plan_matches','athlete_id'), ('race_matches','athlete_id'), ('race_results','athlete_id'), ('athlete_races','athlete_id'),
        ('workout_feedback','athlete_id'), ('pain_reports','athlete_id'), ('run_chats','athlete_id'), ('athlete_badges','athlete_id'),
        ('event_registrations','athlete_id'), ('event_answers','athlete_id'), ('survey_responses','athlete_id'), ('photo_tags','athlete_id'),
        ('push_subscriptions','athlete_id'), ('athlete_devices','athlete_id')) AS v(tbl, col)
    LOOP
      CONTINUE WHEN to_regclass('public.' || t.tbl) IS NULL;
      skip := CASE WHEN t.tbl = 'athlete_activities' THEN ' AND NOT (id = ANY($2))'
                   WHEN t.tbl = 'workout_feedback' THEN ' AND (garmin_activity_id IS NULL OR NOT (garmin_activity_id::text = ANY($3::text[])))' ELSE '' END;
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = t.tbl AND column_name = 'activity_id') INTO has_it;
      IF has_it THEN skip := skip || ' AND (activity_id IS NULL OR NOT (activity_id::text = ANY($2::text[])))'; END IF;
      EXECUTE format('SELECT array_agg(id) FROM public.%I WHERE %I = $1%s', t.tbl, t.col, skip) INTO ids USING p_other, twins, twin_garmin;
      CONTINUE WHEN ids IS NULL;
      done := '{}';
      FOREACH row_id IN ARRAY ids LOOP
        BEGIN
          EXECUTE format('UPDATE public.%I SET %I = $1 WHERE id = $2', t.tbl, t.col) USING p_kept, row_id;
          done := done || row_id;
        EXCEPTION WHEN integrity_constraint_violation OR unique_violation OR check_violation OR exclusion_violation THEN NULL;  -- the kept one has it
        END;
      END LOOP;
      IF array_length(done, 1) > 0 THEN journal := journal || jsonb_build_object(t.tbl, to_jsonb(done)); END IF;
      IF t.tbl = 'athlete_activities' THEN runs := coalesce(array_length(done, 1), 0); END IF;
    END LOOP;
  END IF;

  -- The forms follow the person. One that waits for the club has its answer: they are a member. One of the academy still waits for it.
  FOR f IN SELECT id, status::text AS status, athlete_id FROM signup_requests WHERE id = p_request OR (p_other IS NOT NULL AND athlete_id = p_other) FOR UPDATE LOOP
    IF f.id = p_request AND f.status <> 'pending' AND p_other IS NULL THEN RETURN jsonb_build_object('refused', 'changed'); END IF;
    forms := forms || jsonb_build_object('t', 's', 'id', f.id, 'status', f.status, 'athlete', f.athlete_id);
    UPDATE signup_requests SET athlete_id = p_kept, status = CASE WHEN f.status = 'pending' THEN 'member' ELSE f.status END WHERE id = f.id;
  END LOOP;
  IF p_other IS NULL AND jsonb_array_length(forms) = 0 THEN RETURN jsonb_build_object('refused', 'changed'); END IF;
  IF p_other IS NOT NULL THEN
    FOR f IN SELECT id FROM academy_candidates WHERE athlete_id = p_other FOR UPDATE LOOP
      forms := forms || jsonb_build_object('t', 'a', 'id', f.id);
      UPDATE academy_candidates SET athlete_id = p_kept WHERE id = f.id;
    END LOOP;
  END IF;

  PERFORM account_join_swap(p_kept, p_other, p_request, p_swapped);
  IF p_other IS NOT NULL THEN
    UPDATE athletes SET status = 'removed' WHERE id = p_other;
    -- Which of the two connections the runs come from. Garmin first, as everywhere.
    IF 'garmin' = ANY(p_swapped) THEN UPDATE athletes SET data_source = 'garmin' WHERE id = p_kept;
    ELSIF 'strava' = ANY(p_swapped) AND k.garmin_auth IS NULL THEN UPDATE athletes SET data_source = 'strava' WHERE id = p_kept; END IF;
  END IF;

  INSERT INTO account_joins (id, kept_id, other_id, request_id, verdict, swapped, moved, before, seal, decided_by)
    VALUES (new_id, p_kept, p_other, p_request, 'joined', coalesce(p_swapped, '{}'), journal,
            coalesce(was, '{}'::jsonb) || jsonb_build_object('forms', forms), account_join_seal(new_id, p_kept, p_other, p_request, p_swapped), p_by);
  RETURN jsonb_build_object('id', new_id, 'runs', runs, 'twins', coalesce(array_length(twins, 1), 0));
END $$;

CREATE OR REPLACE FUNCTION public.undo_account_join(p_id uuid, p_by uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j account_joins; t record; col text; ids uuid[]; row_id uuid; f jsonb; st athletes.status%TYPE; src_k athletes.data_source%TYPE; src_o athletes.data_source%TYPE;
BEGIN
  SELECT * INTO j FROM account_joins WHERE id = p_id AND undone_at IS NULL AND verdict = 'joined' FOR UPDATE;
  IF j.id IS NULL THEN RETURN jsonb_build_object('refused', 'not_found'); END IF;
  IF j.decided_at < now() - interval '30 days' THEN RETURN jsonb_build_object('refused', 'too_late'); END IF;
  PERFORM 1 FROM athletes WHERE id IN (j.kept_id, j.other_id) ORDER BY id FOR UPDATE;
  IF j.other_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM athletes WHERE id = j.other_id AND status::text = 'removed') THEN RETURN jsonb_build_object('refused', 'changed'); END IF;
  IF j.seal IS DISTINCT FROM account_join_seal(j.id, j.kept_id, j.other_id, j.request_id, j.swapped) THEN RETURN jsonb_build_object('refused', 'changed'); END IF;

  PERFORM account_join_swap(j.kept_id, j.other_id, j.request_id, j.swapped);
  -- Only what moved, and only what is still there. The runs last, as they came first.
  FOR t IN SELECT key, value FROM jsonb_each(j.moved) ORDER BY key = 'athlete_activities' LOOP
    col := CASE WHEN t.key = 'feed_items' THEN 'author_athlete_id' ELSE 'athlete_id' END;
    SELECT array_agg(v::uuid) INTO ids FROM jsonb_array_elements_text(t.value) v;
    FOREACH row_id IN ARRAY ids LOOP
      BEGIN
        EXECUTE format('UPDATE public.%I SET %I = $1 WHERE id = $2 AND %I = $3', t.key, col, col) USING j.other_id, row_id, j.kept_id;
      EXCEPTION WHEN integrity_constraint_violation OR unique_violation OR check_violation OR exclusion_violation THEN NULL;
      END;
    END LOOP;
  END LOOP;
  FOR f IN SELECT * FROM jsonb_array_elements(coalesce(j.before->'forms', '[]'::jsonb)) LOOP
    IF f->>'t' = 'a' THEN
      UPDATE academy_candidates SET athlete_id = j.other_id WHERE id = (f->>'id')::uuid AND athlete_id = j.kept_id;
    ELSE
      UPDATE signup_requests SET athlete_id = (f->>'athlete')::uuid, status = CASE WHEN status = 'member' THEN f->>'status' ELSE status::text END
       WHERE id = (f->>'id')::uuid AND athlete_id = j.kept_id;
    END IF;
  END LOOP;
  -- Before the second account wakes up: the trigger asks.
  UPDATE account_joins SET undone_at = now(), undone_by = p_by WHERE id = j.id;
  IF j.other_id IS NOT NULL THEN
    st := j.before->>'other_status'; src_k := j.before->>'kept_source'; src_o := j.before->>'other_source';
    UPDATE athletes SET status = st, data_source = src_o WHERE id = j.other_id;
    IF j.swapped && ARRAY['garmin','strava'] THEN UPDATE athletes SET data_source = src_k WHERE id = j.kept_id; END IF;
  END IF;
  RETURN jsonb_build_object('ok', true);
END $$;

REVOKE ALL ON FUNCTION public.account_join_seal(uuid, uuid, uuid, uuid, text[]), public.account_join_swap(uuid, uuid, uuid, text[]),
  public.account_join_stays_asleep(),
  public.join_accounts(uuid, uuid, uuid, text[], uuid), public.undo_account_join(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_accounts(uuid, uuid, uuid, text[], uuid), public.undo_account_join(uuid, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
