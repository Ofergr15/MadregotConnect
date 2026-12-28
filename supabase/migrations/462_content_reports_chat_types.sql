-- 462_content_reports_chat_types.sql — App Store guideline 1.2. Idempotent, changes no row.
-- Three more things a member can report: a pack chat message, a run-together chat message and the
-- message on a shared workout. The route takes them only while the switch
-- chat_reports_in_list is on; until this is applied it answers 503 for them, and the app sends the
-- report to /api/feedback, as today. Undo: run the ADD CONSTRAINT with 203's five types, after
-- deleting (or re-typing) reports of the three new ones.
ALTER TABLE public.content_reports DROP CONSTRAINT IF EXISTS content_reports_target_type_check;
ALTER TABLE public.content_reports ADD CONSTRAINT content_reports_target_type_check
  CHECK (target_type IN ('feed_item', 'comment', 'run_chat_message', 'academy_message', 'photo',
                         'group_chat_message', 'meetup_message', 'workout_share'));
