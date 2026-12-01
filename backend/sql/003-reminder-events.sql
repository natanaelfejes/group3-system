-- One row per sit reminder: when it first fired and which limit (arm_min) was used.
-- stood_within_10 stays null until the backend works it out from the health table (adaptive reminders).
create table if not exists reminder_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references users (user_id) on delete cascade,
  fired_at timestamp with time zone not null,
  arm_min integer not null,
  stood_within_10 boolean null,
  unique (user_id, fired_at)
);
