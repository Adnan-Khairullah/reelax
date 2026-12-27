-- Reelax database. Safe to run more than once.
-- The server calls only the functions below; nothing is open to the public key.
begin;

create table if not exists public.reels (
  id bigint generated always as identity primary key,
  code text not null unique check (code ~ '^[A-Za-z0-9_-]{5,40}$'),
  status text not null default 'waiting' check (status in ('waiting', 'reading', 'ready', 'failed')),
  author text not null default '',
  title text not null default '',
  summary text not null default '',
  spoken text not null default '',
  warnings jsonb not null default '[]',
  error text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.steps (
  id bigint generated always as identity primary key,
  reel_id bigint not null references public.reels (id) on delete cascade,
  position integer not null,
  title text not null,
  why text not null default '',
  action text not null,
  source text not null default '',
  source_ok boolean,
  already_have boolean not null default false,
  status text not null default 'proposed' check (status in ('proposed', 'approved', 'running', 'done', 'failed')),
  result text not null default '',
  approved_at timestamptz
);
create index if not exists steps_reel_id on public.steps (reel_id);

create table if not exists public.helper (
  id boolean primary key default true check (id),
  last_seen timestamptz not null default now()
);

create table if not exists public.login_attempts (
  username text primary key,
  attempts integer not null default 1,
  last_attempt timestamptz not null default now()
);

-- ─── Website ─────────────────────────────────────────────────────────────────

-- Returns how many links were new
create or replace function public.add_reels(p_codes text[])
returns integer language sql set search_path = '' as $$
  with added as (
    insert into public.reels (code) select distinct unnest(p_codes)
    on conflict (code) do nothing returning 1)
  select count(*)::integer from added;
$$;

-- The helper asks every few seconds, also while it works
create or replace function public.helper_on()
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.helper where last_seen > now() - interval '2 minutes');
$$;

-- An approved step waits this long before the PC may take it, so a mistake can be stopped
create or replace function public.starts_at(p_approved_at timestamptz)
returns timestamptz language sql stable set search_path = '' as $$
  select p_approved_at + interval '10 seconds';
$$;

create or replace function public.site_state()
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'now', now(),
    'helper_on', public.helper_on(),
    'reels', coalesce((
      select jsonb_agg(to_jsonb(r) || jsonb_build_object('steps', coalesce((
        select jsonb_agg(to_jsonb(s) || jsonb_build_object('starts_at', public.starts_at(s.approved_at)) order by s.position) from public.steps s where s.reel_id = r.id), '[]'))
        order by r.id desc)
      from public.reels r
      -- Finished reels drop off after a while; anything that still needs the owner stays
      where r.id in (select id from public.reels order by id desc limit 100) or r.status <> 'ready'
        or exists (select 1 from public.steps s where s.reel_id = r.id and s.status <> 'done' and not s.already_have)), '[]'));
$$;

create or replace function public.set_step_approval(p_id bigint, p_approved boolean)
returns void language plpgsql set search_path = '' as $$
begin
  if p_approved then
    update public.steps set status = 'approved', result = '', approved_at = now()
     where id = p_id and status in ('proposed', 'failed') and not already_have;
  else
    update public.steps set status = 'proposed', approved_at = null
     where id = p_id and status = 'approved';
  end if;
  if not found then
    raise exception 'This step has already moved on' using errcode = 'PT409';
  end if;
end;
$$;

create or replace function public.retry_reel(p_id bigint)
returns void language plpgsql set search_path = '' as $$
begin
  update public.reels set status = 'waiting', error = '' where id = p_id and status = 'failed';
  if not found then
    raise exception 'This reel can''t be tried again right now' using errcode = 'PT409';
  end if;
end;
$$;

create or replace function public.remove_reel(p_id bigint)
returns void language plpgsql set search_path = '' as $$
begin
  delete from public.reels r where r.id = p_id and not (public.helper_on()
    and (r.status = 'reading' or exists (select 1 from public.steps s where s.reel_id = r.id and s.status = 'running')));
  if not found then
    raise exception 'Your PC is working on this reel right now' using errcode = 'PT409';
  end if;
end;
$$;

-- ─── Helper on the PC ────────────────────────────────────────────────────────

-- Hands out one job. There is one helper and it says what it is working on, so anything
-- else still marked as in progress was cut off. A cut-off step is never repeated by
-- itself, because part of it may already have been done.
-- Reading changes nothing on the PC, so 3 reels are read at once. Steps go one at a
-- time: two installs could block each other or overwrite the same settings.
drop function if exists public.next_job();
create or replace function public.next_job(p_steps bigint[] default '{}', p_reels bigint[] default '{}')
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_job jsonb;
begin
  insert into public.helper (id) values (true) on conflict (id) do update set last_seen = now();
  update public.reels set status = 'waiting' where status = 'reading' and id <> all (p_reels);
  update public.steps set status = 'failed',
    result = 'Your PC stopped before this finished. Check what was already done before you try again.'
   where status = 'running' and id <> all (p_steps);

  update public.steps set status = 'running' where cardinality(p_steps) = 0 and id = (
    select id from public.steps where status = 'approved' and public.starts_at(approved_at) <= now() order by approved_at, id limit 1 for update skip locked)
  returning jsonb_build_object('type', 'step', 'id', id, 'title', title, 'action', action, 'source', source)
  into v_job;
  if v_job is not null then return v_job; end if;

  update public.reels set status = 'reading' where cardinality(p_reels) < 3 and id = (
    select id from public.reels where status = 'waiting' order by id limit 1 for update skip locked)
  returning jsonb_build_object('type', 'reel', 'id', id, 'code', code)
  into v_job;
  return v_job;
end;
$$;

-- The helper was turned off on purpose, so the website needn't wait for it to go quiet
create or replace function public.helper_off()
returns void language sql set search_path = '' as $$
  update public.helper set last_seen = '-infinity' where id;
$$;

create or replace function public.finish_reel(p_id bigint, p_plan jsonb)
returns void language plpgsql set search_path = '' as $$
begin
  update public.reels set status = 'ready', author = p_plan->>'author', title = p_plan->>'title',
    summary = p_plan->>'summary', spoken = p_plan->>'spoken',
    warnings = p_plan->'warnings'
   where id = p_id and status = 'reading';
  if not found then return; end if; -- a repeated report

  insert into public.steps (reel_id, position, title, why, action, source, source_ok, already_have)
  select p_id, n, s->>'title', s->>'why', s->>'action', s->>'source',
    (s->>'source_ok')::boolean, (s->>'already_have')::boolean
  from jsonb_array_elements(p_plan->'steps') with ordinality as list (s, n);
end;
$$;

create or replace function public.fail_reel(p_id bigint, p_error text)
returns void language sql set search_path = '' as $$
  update public.reels set status = 'failed', error = p_error where id = p_id and status = 'reading';
$$;

create or replace function public.finish_step(p_id bigint, p_ok boolean, p_result text)
returns void language sql set search_path = '' as $$
  update public.steps set status = case when p_ok then 'done' else 'failed' end, result = p_result
   where id = p_id and status = 'running';
$$;

-- ─── Wrong-password limit: 10 tries per address, then a 15 minute wait ───────

-- Counts a try before the password is checked, so tries made at the same moment
-- can't slip past. Returns false while the address is blocked.
create or replace function public.count_login_attempt(p_username text)
returns boolean language plpgsql set search_path = '' as $$
declare
  v_cutoff timestamptz := now() - interval '15 minutes';
  v_attempts integer;
begin
  delete from public.login_attempts where username in (
    select username from public.login_attempts where last_attempt < v_cutoff for update skip locked);

  insert into public.login_attempts as a (username) values (lower(p_username))
  on conflict (username) do update set
    attempts = case when a.last_attempt < v_cutoff then 1 else a.attempts + 1 end,
    -- Tries while blocked don't make the wait longer
    last_attempt = case when a.attempts >= 10 and a.last_attempt >= v_cutoff then a.last_attempt else now() end
  returning attempts into v_attempts;
  return v_attempts <= 10;
end;
$$;

create or replace function public.clear_login_attempts(p_username text)
returns void language sql set search_path = '' as $$
  delete from public.login_attempts where username = lower(p_username);
$$;

-- ─── Permissions: only the server's secret key gets in ───────────────────────

alter table public.reels enable row level security;
alter table public.steps enable row level security;
alter table public.helper enable row level security;
alter table public.login_attempts enable row level security;

revoke all on public.reels, public.steps, public.helper, public.login_attempts from public, anon, authenticated;
grant select, insert, update, delete on public.reels, public.steps, public.helper, public.login_attempts to service_role;
grant usage, select on all sequences in schema public to service_role;

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on all functions in schema public to service_role;

drop function if exists public.helper_busy(); -- from older versions

commit;

-- Make the new tables and functions visible to the API straight away.
notify pgrst, 'reload schema';
