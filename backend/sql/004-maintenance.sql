-- Simulator errors a maintenance worker marked as fixed. The simulator keeps no fixed flag, so we store it.
-- One row per error, matched by desk MAC (lowercase), error code and the simulator's time_s.
create table if not exists error_fixes (
  desk_id text not null,
  error_code integer not null,
  error_time_s numeric not null,
  fixed_at timestamp with time zone not null default now(),
  primary key (desk_id, error_code, error_time_s)
);
-- Desks switched off by maintenance. The simulator has no power endpoint, so the flag lives on the desk row.
alter table desks add column if not exists powered_off boolean not null default false;
