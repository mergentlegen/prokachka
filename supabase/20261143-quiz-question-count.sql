-- The task feed only shows how many questions a test has, yet it read every question with its options and the mentor's
-- texts (all tests of the feed, on every load of every participant). The count is now kept next to the questions.
-- Apply once to an existing database after 20261142; bootstrap.sql includes it for new ones. Running it again changes nothing.
-- Safe before the code that reads it: the column is new and nothing old depends on it.
begin;

alter table public.task_quizzes
  add column if not exists question_count smallint generated always as (jsonb_array_length(questions)) stored;

commit;

notify pgrst, 'reload schema';
