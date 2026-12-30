-- RFC 0119 step 1 (expand): the sign-in's own schema, and a role for it.
-- tekio.rfcs/rfcs/0119-own-sign-in.md
--
-- Purely additive. Nothing in `public` is touched, and PostgREST does not
-- expose this schema. The API reaches it over a direct connection as
-- `signin_service`, which is granted nothing outside it, so a hole in the app's
-- own routes does not open the sign-in's tables, nor the other way round.
--
-- The role is created without a password, so nobody can use it until one is
-- set by hand: `alter role signin_service with password '…'`. This repository
-- is public; the password never stands in a file.

do $$
begin
  if not exists (select from pg_roles where rolname = 'signin_service') then
    create role signin_service login noinherit;
  end if;
end $$;

create schema signin;
revoke all on schema signin from public;

create table signin.account (
  id         uuid primary key default gen_random_uuid(),
  status     text not null default 'active' check (status in ('active', 'closed')),
  created_at timestamptz not null default now()
);

create table signin.account_email (
  account_id  uuid primary key references signin.account on delete cascade,
  -- As the person typed it the first time: where every email goes.
  typed       text not null,
  -- As it is compared: ASCII, lower case, byte by byte, so no two addresses
  -- that only look the same are taken for one.
  compared    text collate "C" not null unique check (compared ~ '^[\x21-\x7e]+$' and compared = lower(compared)),
  verified_at timestamptz not null default now()
);

create table signin.session (
  id           uuid primary key default gen_random_uuid(),
  account_id   uuid not null references signin.account on delete cascade,
  -- 'web' keeps its key in a cookie, 'app' sends it in a header. Never both.
  client       text not null check (client in ('web', 'app')),
  device_hash  bytea not null,
  device_name  text not null,
  place        text,
  proof        text not null check (proof in ('code')),
  proven_at    timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '1 year',
  ended_at     timestamptz,
  ended_why    text check (ended_why in ('signed_out', 'ended_elsewhere', 'replaced', 'copied'))
);
create index on signin.session (account_id);
create index on signin.session (device_hash);

create table signin.session_key (
  hash        bytea primary key,
  session_id  uuid not null references signin.session on delete cascade,
  state       text not null check (state in ('next', 'current', 'old')),
  made_at     timestamptz not null default now(),
  replaced_at timestamptz
);
-- A session has one current key, and at most one waiting to follow it.
create unique index on signin.session_key (session_id, state) where state <> 'old';
create index on signin.session_key (session_id);

create table signin.email_challenge (
  id           uuid primary key,
  purpose      text not null check (purpose in ('sign_in')),
  typed        text not null,
  compared     text collate "C" not null,
  code_hmac    text not null,
  device_hash  bytea not null,
  -- Whether the device had signed in to this address before it asked.
  known_device boolean not null,
  network_hmac text not null,
  tries        int not null default 0,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '10 minutes',
  closed_at    timestamptz
);
create index on signin.email_challenge (compared, created_at);
create index on signin.email_challenge (network_hmac, created_at);
create index on signin.email_challenge (device_hash) where closed_at is null;

-- What happened and when. Never an address, a code or a key.
create table signin.security_event (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  account_id uuid references signin.account on delete cascade,
  session_id uuid,
  kind       text not null
);
create index on signin.security_event (account_id);

-- Row level security with no policy for anyone else: the grants below already
-- keep the other roles out, and this keeps them out if a grant slips.
do $$
declare t text;
begin
  foreach t in array array['account', 'account_email', 'session', 'session_key', 'email_challenge', 'security_event'] loop
    execute format('alter table signin.%I enable row level security', t);
    execute format('create policy "The sign-in service" on signin.%I to signin_service using (true) with check (true)', t);
  end loop;
end $$;

grant usage on schema signin to signin_service;
grant select, insert, update on signin.account, signin.account_email, signin.session, signin.email_challenge to signin_service;
grant select, insert, update, delete on signin.session_key to signin_service;
-- Events can be added, never read back, changed or removed.
grant insert on signin.security_event to signin_service;

-- What is kept, and for how long: codes 1 day, ended sessions 90 days, events
-- 12 months. A session unused for 90 days has ended too.
create function signin.sweep() returns void
language sql security definer set search_path = '' as $$
  delete from signin.email_challenge where created_at < now() - interval '1 day';
  delete from signin.session
   where coalesce(ended_at, least(expires_at, last_seen_at + interval '90 days')) < now() - interval '90 days';
  delete from signin.security_event where at < now() - interval '12 months';
$$;
revoke all on function signin.sweep() from public;

do $$
begin
  if exists (select from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('signin-sweep', '17 3 * * *', 'select signin.sweep()');
  end if;
end $$;
