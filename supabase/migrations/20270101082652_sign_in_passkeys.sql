-- RFC 0119 step 4: passkeys (finger, face or screen lock).
-- tekio.rfcs/rfcs/0119-own-sign-in.md
--
-- Purely additive, and only in the schema `signin`, which nothing reads until
-- the sign-in is switched on. Deleting an account deletes these rows with it.

-- What a passkey gives back to say whose it is: random, so that neither the
-- address nor our own id stands in somebody's password manager. Made with the
-- first passkey.
alter table signin.account add column passkey_handle bytea unique;

create table signin.passkey (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null references signin.account on delete cascade,
  credential_id bytea not null unique,
  public_key    bytea not null,
  -- How often it was used, where the device counts; 0 for one kept in a
  -- password manager. One that goes back is a copy.
  counter       bigint not null,
  -- How the browser reaches it, in its own words, with commas between.
  transports    text not null,
  name          text not null,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz
);
create index on signin.passkey (account_id);

-- What a passkey has to sign, for 5 minutes, once, on the device that asked.
-- The two that are about an account also belong to the session that asked.
create table signin.passkey_challenge (
  hash         bytea primary key,
  purpose      text not null check (purpose in ('sign_in', 'confirm', 'add')),
  device_hash  bytea not null,
  session_id   uuid references signin.session on delete cascade,
  network_hmac text not null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '5 minutes',
  check ((purpose = 'sign_in') = (session_id is null))
);
create index on signin.passkey_challenge (network_hmac, created_at);
create index on signin.passkey_challenge (session_id) where session_id is not null;

alter table signin.session
  drop constraint session_proof_check,
  add constraint session_proof_check check (proof in ('code', 'passkey'));

alter table signin.account_change
  drop constraint account_change_kind_check,
  add constraint account_change_kind_check check (kind in ('new_device', 'email', 'passkey_added', 'passkey_removed'));

alter table signin.passkey enable row level security;
alter table signin.passkey_challenge enable row level security;
create policy "The sign-in service" on signin.passkey to signin_service using (true) with check (true);
create policy "The sign-in service" on signin.passkey_challenge to signin_service using (true) with check (true);
grant select, insert, update, delete on signin.passkey to signin_service;
grant select, insert, delete on signin.passkey_challenge to signin_service;

-- Also forgets what was asked of a passkey, after a day.
create or replace function signin.sweep() returns void
language sql security definer set search_path = '' as $$
  delete from signin.email_challenge where created_at < now() - interval '1 day';
  delete from signin.passkey_challenge where created_at < now() - interval '1 day';
  delete from signin.session
   where coalesce(ended_at, least(expires_at, last_seen_at + interval '90 days')) < now() - interval '90 days';
  delete from signin.account_change where expires_at < now() - interval '30 days';
  delete from signin.security_event where at < now() - interval '12 months';
$$;
