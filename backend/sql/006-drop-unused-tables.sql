-- Tables no code reads or writes any more. Run once after the code that stopped using them is deployed.
drop table if exists reminder_events;
drop table if exists desk_usage_daily;
drop table if exists presence_intervals;
