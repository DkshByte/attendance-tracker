-- ============================================================
-- Bunkr — exams, posted from the dashboard
-- Run AFTER 01–15, as one script. It is idempotent.
--
-- The app used to carry the mid-sem date sheet in its own code, so
-- the end-sems would have needed a release. Now an exam is a row:
-- it appears on `show_from`, closes its days to attendance, and
-- disappears after `to_date`, with no deploy and no APK.
--
-- The dashboard changes dates and adds the hours once the college
-- publishes them (start_min / end_min are minutes after midnight,
-- both set or both null). In the SQL editor, with example numbers:
--
--   update public.exams
--      set from_date = '2026-12-16', to_date = '2026-12-29',
--          start_min = 600, end_min = 780,            -- 10:00 to 13:00
--          papers = '[{"iso":"2026-12-16","k":"PPS"}]'
--    where id = 'endsem-2026-12';
--
-- `k` is a subject key the app knows (PPS, PHL, BEE, SMT, CSL, EM).
-- The app ignores any paper outside from_date..to_date or with a key
-- it does not know, so a typo costs one row, not the screen.
-- ============================================================


-- ---------- STEP 1 · the table ----------

create table if not exists public.exams (
  id        text primary key,
  name      text not null check (length(name) between 1 and 40),
  from_date date not null,
  to_date   date not null,
  show_from date not null,
  units     int[] not null default '{0,1,2,3}',
  start_min int,
  end_min   int,
  papers    jsonb not null default '[]' check (jsonb_typeof(papers) = 'array'),
  constraint exams_span  check (to_date >= from_date and to_date - from_date <= 45),
  constraint exams_show  check (show_from <= from_date),
  constraint exams_times check ((start_min is null and end_min is null)
    or (start_min is not null and end_min is not null
        and start_min >= 0 and start_min < end_min and end_min <= 1440))
);


-- ---------- STEP 2 · who may do what ----------
-- Everyone reads, signed in or not: exam days change the budget
-- maths, and a signed-out student's numbers must not disagree with a
-- signed-in one's. No write policy and no write grant at all, so only
-- the dashboard (service role) can post one — not a CR, not the
-- publishable key.

alter table public.exams enable row level security;

drop policy if exists "anyone reads" on public.exams;
create policy "anyone reads" on public.exams
  for select using (true);

revoke all on public.exams from anon, authenticated;
grant select on public.exams to anon, authenticated;


-- ---------- STEP 3 · the view the app reads ----------
-- `live` is decided by the server's clock in India, so the app and
-- the dashboard agree on which day it is. security_invoker makes the
-- view obey the table's RLS as the caller, not as its owner.

create or replace view public.exams_now with (security_invoker = true) as
  select e.id, e.name, e.from_date, e.to_date, e.show_from, e.units, e.start_min, e.end_min, e.papers,
         ((now() at time zone 'Asia/Kolkata')::date between e.show_from and e.to_date) as live
    from public.exams e;

revoke all on public.exams_now from anon, authenticated;
grant select on public.exams_now to anon, authenticated;


-- ---------- STEP 4 · the exams we know of ----------
-- End-sems: dates only, hours to be added when the college posts them.
-- Mid-sems: dates only and no papers — it keeps those days out of
-- attendance (the app also carries them, so past marks never move).

insert into public.exams (id, name, from_date, to_date, show_from, units, papers) values
('endsem-2026-12', 'End-sems', '2026-12-17', '2026-12-30', '2026-11-30', '{0,1,2,3}', '[
  {"iso":"2026-12-17","k":"PPS"},
  {"iso":"2026-12-19","k":"PHL"},
  {"iso":"2026-12-22","k":"BEE"},
  {"iso":"2026-12-24","k":"SMT"},
  {"iso":"2026-12-28","k":"CSL"},
  {"iso":"2026-12-30","k":"EM"}
]'),
('midsem-2026-10', 'Mid-sems', '2026-10-05', '2026-10-10', '2026-10-05', '{0,1}', '[]')
on conflict (id) do nothing;
