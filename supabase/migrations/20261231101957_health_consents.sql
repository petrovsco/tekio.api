-- The person's yes to keeping their health data, and the way to take it back
-- (RFC 0120). The API asks before it writes a health reading, and records here
-- which words were agreed to and when.
--
-- Expand only (supabase/README.md, the migration policy): a new table and a new
-- function; the build on `master` reads neither.

create table public.health_consents (
  id           bigint generated always as identity primary key,
  user_id      uuid        not null,
  -- The version of the words that were on the screen: HEALTH_CONSENT in
  -- packages/core/src/healthConsent.ts, at the commit that carried them.
  version      text        not null check (version <> ''),
  given_at     timestamptz not null default now(),
  -- Taken back, or followed by a yes to newer words.
  ended_at     timestamptz check (ended_at >= given_at),
  origin       text
);

comment on table public.health_consents is
  'Each yes to keeping health data: the words agreed to, when, and when it ended. Kept after that as the record. RFC 0120.';

-- One yes stands at a time; it is also the row the API looks up.
create unique index health_consents_standing on public.health_consents (user_id) where ended_at is null;

alter table public.health_consents enable row level security;
create policy "Owner reads" on public.health_consents for select to authenticated
  using (user_id = (select app.current_user_id()));

-- The record is written by the two functions below and by nothing else, so
-- nobody can backdate a yes, their own included.
revoke all on public.health_consents from anon, authenticated;
grant select on public.health_consents to authenticated;
-- The Garmin sync asks whether the yes was taken back.
grant select on public.health_consents to service_role;

-- Says yes to `p_version`, and returns when. The same words twice are one yes;
-- new words end the old one and start their own.
create function public.give_health_consent(p_version text, p_origin text default null)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user  uuid := app.current_user_id();
  v_given timestamptz;
begin
  if v_user is null then
    raise exception 'give_health_consent: nobody is signed in' using errcode = '42501';
  end if;
  update public.health_consents set ended_at = now()
   where user_id = v_user and ended_at is null and version <> p_version;
  insert into public.health_consents (user_id, version, origin) values (v_user, p_version, p_origin)
    on conflict (user_id) where ended_at is null do nothing;
  select given_at into v_given from public.health_consents where user_id = v_user and ended_at is null;
  return v_given;
end $$;

-- Takes the yes back and erases every health reading the person has, in one
-- transaction: all of it or none. The training stays: a cardio or a sport
-- session loses its heart rate and what the watch worked out from it.
--
-- It does what it says whether or not a yes stands, so readings from before
-- the question was asked can go too.
create function public.withdraw_health_consent()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null then
    raise exception 'withdraw_health_consent: nobody is signed in' using errcode = '42501';
  end if;
  delete from public.sleep_logs       where user_id = v_user;
  delete from public.readiness_inputs where user_id = v_user;
  delete from public.bodyweight_logs  where user_id = v_user;
  delete from public.sauna_sessions   where user_id = v_user;
  delete from public.cold_sessions    where user_id = v_user;
  delete from public.blood_donations  where user_id = v_user;
  update public.cardio_sessions
     set avg_heart_rate = null, max_heart_rate = null, zone_distribution = null, aerobic_te = null,
         anaerobic_te = null, training_effect_label = null, training_load = null
   where user_id = v_user;
  update public.sport_sessions
     set avg_heart_rate = null, max_heart_rate = null, zone_distribution = null, aerobic_te = null,
         anaerobic_te = null, training_effect_label = null, training_load = null
   where user_id = v_user;
  update public.user_profiles set hr_max_override = null, hr_max_source = null where id = v_user;
  update public.health_consents set ended_at = now() where user_id = v_user and ended_at is null;
end $$;

-- Supabase grants execute on a new public function to anon by default.
revoke all on function public.give_health_consent(text, text), public.withdraw_health_consent() from public, anon;
grant execute on function public.give_health_consent(text, text), public.withdraw_health_consent() to authenticated;
