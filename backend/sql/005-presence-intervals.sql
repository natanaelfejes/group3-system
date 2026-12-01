-- Numbered 005 on purpose: 004 lives on #17.
-- When a person was at the desk (see docs/health-logic.md, "Time at the desk"). Written in batches by the backend
-- from the presence heartbeat; an open interval is rewritten with a later end at every flush (same start). Stats read it.
create table if not exists presence_intervals (
  id bigint generated always as identity primary key,
  user_id uuid not null references users (user_id) on delete cascade,
  started_at timestamp with time zone not null,
  ended_at timestamp with time zone not null,
  check (ended_at > started_at)
);
-- an earlier 005 made this a plain index; the upsert needs it unique
drop index if exists presence_intervals_user_time;
create unique index presence_intervals_user_time on presence_intervals (user_id, started_at);
