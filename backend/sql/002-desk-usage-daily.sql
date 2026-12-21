-- dropped by 006
-- One snapshot per desk per day of the simulator's usage counters (totals, not deltas) and its error list length.
-- Used by GET /api/maintenance/anomalies. Until this is run the endpoint only returns live stuck-desk flags.
create table if not exists desk_usage_daily (
  desk_id uuid not null references desks (desk_id) on delete cascade,
  day date not null,
  sit_stand_total integer null,
  activations_total integer null,
  error_count integer not null default 0,
  primary key (desk_id, day)
);
