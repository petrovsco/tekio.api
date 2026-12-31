-- RFC 0119 step 3: "Is it you?", changing the email, "It was not me", and
-- deleting the account.
-- tekio.rfcs/rfcs/0119-own-sign-in.md
--
-- Touches only the schema `signin`, which nothing reads until the sign-in is
-- switched on. One function reaches outside it, `signin.delete_account`, and
-- it does nothing before somebody deletes their own account.

-- A code can now also confirm who is there, or prove a new address. Those two
-- belong to the session that asked for them, and end with it.
alter table signin.email_challenge
  drop constraint email_challenge_purpose_check,
  add constraint email_challenge_purpose_check check (purpose in ('sign_in', 'confirm', 'change_email')),
  add column session_id uuid references signin.session on delete cascade,
  add constraint email_challenge_session_check check ((purpose = 'sign_in') = (session_id is null));
create index on signin.email_challenge (session_id) where session_id is not null;

alter table signin.session
  drop constraint session_ended_why_check,
  add constraint session_ended_why_check
    check (ended_why in ('signed_out', 'ended_elsewhere', 'replaced', 'copied', 'email_changed', 'undone'));

-- What the owner is told about by email, and can take back for 7 days.
create table signin.account_change (
  -- In the order they happened: taking one back takes back the later ones too.
  id           bigint generated always as identity primary key,
  account_id   uuid not null references signin.account on delete cascade,
  kind         text not null check (kind in ('new_device', 'email')),
  -- The address the account was moved away from. Until the 7 days are over
  -- nobody else can have it, so there is always something to go back to.
  old_typed    text,
  old_compared text collate "C",
  -- Of the key in the emailed link.
  undo_hash    bytea not null unique,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '7 days',
  undone_at    timestamptz,
  check ((kind = 'email') = (old_typed is not null and old_compared is not null))
);
create index on signin.account_change (account_id);
create index on signin.account_change (old_compared) where old_compared is not null;

alter table signin.account_change enable row level security;
create policy "The sign-in service" on signin.account_change to signin_service using (true) with check (true);
grant select, insert, update on signin.account_change to signin_service;

-- Deletes the account of a session and everything filed under it, in the app's
-- tables too: the one thing the sign-in's role can do outside its schema. It
-- takes a session, not an account, and looks the proof up itself, so a mistake
-- in the API cannot delete an account that nobody has just proven is theirs.
create function signin.delete_account(p_session uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_account uuid;
  v_table   text;
begin
  select s.account_id into v_account from signin.session s
   where s.id = p_session and s.ended_at is null and s.expires_at > now()
     and s.proven_at > now() - interval '10 minutes';
  if v_account is null then return false; end if;

  -- Every table with a person's rows, those added later too. The catalogues go
  -- last, because the logs point to them.
  for v_table in
    select c.relname
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      join pg_catalog.pg_attribute a on a.attrelid = c.oid
     where n.nspname = 'public' and c.relkind in ('r', 'p')
       and a.attname = 'user_id' and not a.attisdropped
     order by c.relname in ('exercises', 'sport_types'), c.relname
  loop
    execute format('delete from public.%I where user_id = $1', v_table) using v_account;
  end loop;
  delete from public.user_profiles where id = v_account;

  -- The login of Supabase Auth, while that one is still in use.
  if to_regclass('auth.users') is not null then
    execute 'delete from auth.users where id = $1 or raw_app_meta_data ->> ''user_id'' = $1::text' using v_account;
  end if;

  -- Codes are kept by address, not by account.
  delete from signin.email_challenge c
   where c.compared in (
     select e.compared from signin.account_email e where e.account_id = v_account
     union all
     select h.old_compared from signin.account_change h where h.account_id = v_account and h.kind = 'email');
  delete from signin.account where id = v_account;
  return true;
end $$;
revoke all on function signin.delete_account(uuid) from public;
grant execute on function signin.delete_account(uuid) to signin_service;

-- Also forgets a change, 30 days after it can no longer be taken back.
create or replace function signin.sweep() returns void
language sql security definer set search_path = '' as $$
  delete from signin.email_challenge where created_at < now() - interval '1 day';
  delete from signin.session
   where coalesce(ended_at, least(expires_at, last_seen_at + interval '90 days')) < now() - interval '90 days';
  delete from signin.account_change where expires_at < now() - interval '30 days';
  delete from signin.security_event where at < now() - interval '12 months';
$$;
