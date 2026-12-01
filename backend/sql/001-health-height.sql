-- Desk height (mm) when the position change was confirmed. Old rows stay null.
alter table health add column height_mm integer null check (height_mm between 600 and 1400);
