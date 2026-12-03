-- KB improvement data (2026-12-03). Default: counts only. Sanitized text ONLY with explicit opt-in consent.
-- Never stores crisis turns (server drops them before calling these functions). Writes only via service-role API (/api/sample).

-- 1) consent on the profile (default off). Changed only through set_improve_consent (server-side timestamp).
alter table public.profiles add column if not exists improve_consent boolean not null default false;
alter table public.profiles add column if not exists improve_consent_at timestamptz;

-- 2) sanitized samples (opt-in only). Linked to the user so withdrawal / account deletion removes them.
create table if not exists public.kb_samples (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  user_id uuid not null references auth.users(id) on delete cascade,
  text text not null check (char_length(text) between 2 and 600),
  topic text check (topic is null or topic ~ '^[a-z_]{1,20}$'),
  state text check (state is null or state in ('rushed','calm','shock')),
  hstage text check (hstage is null or hstage in ('opening','exploring','reframing','choosing','closing')),
  reason text check (reason is null or reason in ('kb_miss','ai_free','options_none'))
);
create index if not exists kb_samples_created on public.kb_samples(created_at desc);

-- 3) anonymous counts (no user id, no text)
create table if not exists public.kb_miss_counts (
  day date not null default current_date,
  topic text not null default '' check (topic ~ '^[a-z_]{0,20}$'),
  state text not null default 'calm' check (state in ('rushed','calm','shock')),
  reason text not null default 'kb_miss' check (reason in ('kb_miss','ai_free','options_none')),
  n int not null default 0,
  primary key (day, topic, state, reason)
);
-- per-user daily write cap (abuse guard); holds no content
create table if not exists public.kb_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null default current_date,
  counts int not null default 0,
  samples int not null default 0,
  primary key (user_id, day)
);

alter table public.kb_samples enable row level security;
alter table public.kb_miss_counts enable row level security;
alter table public.kb_usage enable row level security;
revoke all on public.kb_samples, public.kb_miss_counts, public.kb_usage from anon, authenticated;
grant select, delete on public.kb_samples to authenticated;      -- filtered by RLS: admins only
grant select on public.kb_miss_counts to authenticated;           -- filtered by RLS: admins only
drop policy if exists kb_samples_admin_select on public.kb_samples;
create policy kb_samples_admin_select on public.kb_samples for select to authenticated using (public.is_admin());
drop policy if exists kb_samples_admin_delete on public.kb_samples;
create policy kb_samples_admin_delete on public.kb_samples for delete to authenticated using (public.is_admin());
drop policy if exists kb_counts_admin_select on public.kb_miss_counts;
create policy kb_counts_admin_select on public.kb_miss_counts for select to authenticated using (public.is_admin());
-- kb_usage: no policies => no client access at all

-- 4) consent: the user sets it for themself. Withdrawing deletes everything they contributed.
create or replace function public.set_improve_consent(p_on boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'auth' using errcode = '42501'; end if;
  update public.profiles set improve_consent = coalesce(p_on, false), improve_consent_at = now() where id = auth.uid();
  if not coalesce(p_on, false) then delete from public.kb_samples where user_id = auth.uid(); end if;
  return jsonb_build_object('improve_consent', coalesce(p_on, false));
end $$;
revoke all on function public.set_improve_consent(boolean) from public, anon;
grant execute on function public.set_improve_consent(boolean) to authenticated;

create or replace function public.get_improve_consent() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select improve_consent from public.profiles where id = auth.uid()), false) $$;
revoke all on function public.get_improve_consent() from public, anon;
grant execute on function public.get_improve_consent() to authenticated;

-- 5) server-only writers (service_role). Consent is re-checked here, in the DB.
create or replace function public.kb_count_hit(p_user uuid, p_topic text, p_state text, p_reason text) returns boolean
language plpgsql security definer set search_path = public as $$
declare c int;
begin
  if p_user is null then return false; end if;
  insert into public.kb_usage(user_id, day, counts) values (p_user, current_date, 1)
    on conflict (user_id, day) do update set counts = public.kb_usage.counts + 1 returning counts into c;
  if c > 300 then return false; end if;
  insert into public.kb_miss_counts(day, topic, state, reason, n)
    values (current_date, coalesce(nullif(p_topic, ''), ''), coalesce(p_state, 'calm'), coalesce(p_reason, 'kb_miss'), 1)
    on conflict (day, topic, state, reason) do update set n = public.kb_miss_counts.n + 1;
  return true;
end $$;

create or replace function public.kb_sample_add(p_user uuid, p_text text, p_topic text, p_state text, p_hstage text, p_reason text) returns boolean
language plpgsql security definer set search_path = public as $$
declare ok boolean; c int;
begin
  if p_user is null then return false; end if;
  select improve_consent into ok from public.profiles where id = p_user;
  if not coalesce(ok, false) then return false; end if;
  insert into public.kb_usage(user_id, day, samples) values (p_user, current_date, 1)
    on conflict (user_id, day) do update set samples = public.kb_usage.samples + 1 returning samples into c;
  if c > 40 then return false; end if;
  insert into public.kb_samples(user_id, text, topic, state, hstage, reason)
    values (p_user, left(p_text, 600), nullif(p_topic, ''), p_state, p_hstage, coalesce(p_reason, 'kb_miss'));
  return true;
end $$;
revoke all on function public.kb_count_hit(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.kb_sample_add(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.kb_count_hit(uuid, text, text, text) to service_role;
grant execute on function public.kb_sample_add(uuid, text, text, text, text, text) to service_role;
