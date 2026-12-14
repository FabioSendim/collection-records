-- Run in the Supabase SQL Editor as the project administrator.
-- Only the configured owner can read or save the collection.

begin;

create table if not exists public.collection_state (
  id boolean primary key default true check (id),
  version bigint not null default 0 check (version >= 0),
  payload jsonb,
  updated_at timestamptz not null default now(),
  constraint collection_state_payload_check check (
    (version = 0 and payload is null)
    or (version > 0 and payload is not null and jsonb_typeof(payload) = 'object')
  )
);

-- Store images separately so editing a note does not upload every image again.
create table if not exists public.collection_assets (
  hash text primary key check (hash ~ '^[0-9a-f]{64}$'),
  content text not null check (
    content ~ '^data:image/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$'
  ),
  created_at timestamptz not null default now()
);

create table if not exists public.collection_prices (
  id boolean primary key default true check (id),
  version bigint not null default 0 check (version >= 0),
  prices jsonb not null default '{}'::jsonb check (jsonb_typeof(prices) = 'object')
);

create table if not exists public.collection_wishlist (
  id boolean primary key default true check (id),
  version bigint not null default 0 check (version >= 0),
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array')
);

create table if not exists public.collection_favourites (
  id boolean primary key default true check (id),
  version bigint not null default 0 check (version >= 0),
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array')
);

create table if not exists public.collection_journal (
  id boolean primary key default true check (id),
  version bigint not null default 0 check (version >= 0),
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array')
);

alter table public.collection_state enable row level security;
alter table public.collection_assets enable row level security;
alter table public.collection_prices enable row level security;
alter table public.collection_wishlist enable row level security;
alter table public.collection_favourites enable row level security;
alter table public.collection_journal enable row level security;

revoke all on public.collection_state from public, anon, authenticated;
revoke all on public.collection_assets from public, anon, authenticated;
revoke all on public.collection_prices from public, anon, authenticated;
revoke all on public.collection_wishlist from public, anon, authenticated;
revoke all on public.collection_favourites from public, anon, authenticated;
revoke all on public.collection_journal from public, anon, authenticated;
grant select on public.collection_state to authenticated;
grant select on public.collection_assets to authenticated;
grant select on public.collection_prices to authenticated;
grant select on public.collection_wishlist to authenticated;
grant select on public.collection_favourites to authenticated;
grant select on public.collection_journal to authenticated;
grant insert on public.collection_assets to authenticated;

drop policy if exists collection_state_public_read on public.collection_state;
drop policy if exists collection_state_owner_read on public.collection_state;
create policy collection_state_owner_read on public.collection_state
  for select to authenticated
  using (auth.uid() = 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid);

drop policy if exists collection_assets_public_read on public.collection_assets;
drop policy if exists collection_assets_owner_read on public.collection_assets;
create policy collection_assets_owner_read on public.collection_assets
  for select to authenticated
  using (auth.uid() = 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid);

drop policy if exists collection_assets_owner_insert on public.collection_assets;
create policy collection_assets_owner_insert on public.collection_assets
  for insert to authenticated
  with check (auth.uid() = 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid);

drop policy if exists collection_prices_owner_read on public.collection_prices;
create policy collection_prices_owner_read on public.collection_prices
  for select to authenticated
  using (auth.uid() = 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid);

drop policy if exists collection_wishlist_owner_read on public.collection_wishlist;
create policy collection_wishlist_owner_read on public.collection_wishlist
  for select to authenticated
  using (auth.uid() = 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid);

drop policy if exists collection_favourites_owner_read on public.collection_favourites;
create policy collection_favourites_owner_read on public.collection_favourites
  for select to authenticated
  using (auth.uid() = 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid);

drop policy if exists collection_journal_owner_read on public.collection_journal;
create policy collection_journal_owner_read on public.collection_journal
  for select to authenticated
  using (auth.uid() = 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid);

insert into public.collection_state (id) values (true)
  on conflict (id) do nothing;
insert into public.collection_prices (id) values (true)
  on conflict (id) do nothing;
insert into public.collection_wishlist (id) values (true)
  on conflict (id) do nothing;
insert into public.collection_favourites (id) values (true)
  on conflict (id) do nothing;
insert into public.collection_journal (id) values (true)
  on conflict (id) do nothing;

create or replace function public.save_collection_journal(expected_version bigint, new_items jsonb)
returns public.collection_journal
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.collection_journal;
begin
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can save the journal.' using errcode = '42501';
  end if;
  if expected_version is null or expected_version < 0
    or new_items is null or pg_catalog.jsonb_typeof(new_items) <> 'array' then
    raise exception 'Invalid journal or version.' using errcode = '22023';
  end if;
  if exists (
    select 1 from pg_catalog.jsonb_array_elements(new_items) as entry(value)
    where pg_catalog.jsonb_typeof(entry.value) <> 'object'
      or pg_catalog.jsonb_typeof(entry.value->'id') is distinct from 'string'
      or (entry.value->>'id') !~ '^[0-9a-f]{32}$'
      or pg_catalog.jsonb_typeof(entry.value->'key') is distinct from 'string'
      or pg_catalog.length(entry.value->>'key') not between 1 and 1000
      or pg_catalog.length(pg_catalog.btrim(entry.value->>'key')) = 0
      or pg_catalog.jsonb_typeof(entry.value->'artist') is distinct from 'string'
      or pg_catalog.length(entry.value->>'artist') not between 1 and 1000
      or pg_catalog.length(pg_catalog.btrim(entry.value->>'artist')) = 0
      or pg_catalog.jsonb_typeof(entry.value->'title') is distinct from 'string'
      or pg_catalog.length(entry.value->>'title') not between 1 and 1000
      or pg_catalog.length(pg_catalog.btrim(entry.value->>'title')) = 0
      or pg_catalog.jsonb_typeof(entry.value->'at') is distinct from 'string'
      or (entry.value->>'at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
      or (entry.value->>'at')::pg_catalog.timestamptz is null
  ) or (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(new_items))
       <> (select pg_catalog.count(distinct (entry.value->>'id')) from pg_catalog.jsonb_array_elements(new_items) as entry(value)) then
    raise exception 'Invalid journal entries.' using errcode = '22023';
  end if;
  update public.collection_journal set items = new_items, version = version + 1
  where id = true and version = expected_version returning * into saved;
  if not found then
    raise exception 'The journal changed on another device. Reload before saving.' using errcode = '40001';
  end if;
  return saved;
end;
$$;

revoke all on function public.save_collection_journal(bigint, jsonb) from public, anon;
grant execute on function public.save_collection_journal(bigint, jsonb) to authenticated;

create or replace function public.save_collection_favourites(
  expected_version bigint,
  new_items jsonb
)
returns public.collection_favourites
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.collection_favourites;
begin
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can save favourites.' using errcode = '42501';
  end if;
  if expected_version is null or expected_version < 0
    or new_items is null or pg_catalog.jsonb_typeof(new_items) <> 'array' then
    raise exception 'Invalid favourites or version.' using errcode = '22023';
  end if;
  if exists (
    select 1 from pg_catalog.jsonb_array_elements(new_items) as entry(value)
    where pg_catalog.jsonb_typeof(entry.value) <> 'string'
      or pg_catalog.length(entry.value #>> '{}') < 1
      or pg_catalog.length(entry.value #>> '{}') > 1000
  ) or (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(new_items))
       <> (select pg_catalog.count(distinct entry.value) from pg_catalog.jsonb_array_elements(new_items) as entry(value)) then
    raise exception 'Invalid favourite keys.' using errcode = '22023';
  end if;
  update public.collection_favourites
  set items = new_items, version = version + 1
  where id = true and version = expected_version
  returning * into saved;
  if not found then
    raise exception 'Favourites changed on another device. Reload before saving.' using errcode = '40001';
  end if;
  return saved;
end;
$$;

revoke all on function public.save_collection_favourites(bigint, jsonb) from public, anon;
grant execute on function public.save_collection_favourites(bigint, jsonb) to authenticated;

create or replace function public.save_collection_wishlist(
  expected_version bigint,
  new_items jsonb
)
returns public.collection_wishlist
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.collection_wishlist;
begin
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can save the wishlist.' using errcode = '42501';
  end if;
  if expected_version is null or expected_version < 0
    or new_items is null or pg_catalog.jsonb_typeof(new_items) <> 'array' then
    raise exception 'Invalid wishlist or version.' using errcode = '22023';
  end if;
  update public.collection_wishlist
  set items = new_items, version = version + 1
  where id = true and version = expected_version
  returning * into saved;
  if not found then
    raise exception 'Wishlist changed on another device. Reload before saving.' using errcode = '40001';
  end if;
  return saved;
end;
$$;

revoke all on function public.save_collection_wishlist(bigint, jsonb) from public, anon;
grant execute on function public.save_collection_wishlist(bigint, jsonb) to authenticated;

create or replace function public.save_collection_prices(
  expected_version bigint,
  new_prices jsonb
)
returns public.collection_prices
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.collection_prices;
begin
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can save prices.' using errcode = '42501';
  end if;
  if expected_version is null or expected_version < 0
    or new_prices is null or pg_catalog.jsonb_typeof(new_prices) <> 'object' then
    raise exception 'Invalid prices or version.' using errcode = '22023';
  end if;
  if exists (
    select 1 from pg_catalog.jsonb_each(new_prices) as entry(key, value)
    where entry.key !~ '^([1-9][0-9]{0,9}|manual-[0-9a-f]{32})$'
      or pg_catalog.jsonb_typeof(entry.value) <> 'string'
      or (entry.value #>> '{}') !~ '^[0-9]{1,8}\.[0-9]{2}$'
  ) then
    raise exception 'Invalid release ID or price.' using errcode = '22023';
  end if;
  update public.collection_prices
  set prices = new_prices, version = version + 1
  where id = true and version = expected_version
  returning * into saved;
  if not found then
    raise exception 'Prices changed on another device. Reload before saving.' using errcode = '40001';
  end if;
  return saved;
end;
$$;

revoke all on function public.save_collection_prices(bigint, jsonb) from public, anon;
grant execute on function public.save_collection_prices(bigint, jsonb) to authenticated;

-- Compare versions atomically to prevent a stale browser overwriting changes
-- saved on another device. Direct updates are not granted to browser clients.
create or replace function public.save_collection(
  expected_version bigint,
  new_payload jsonb
)
returns public.collection_state
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.collection_state;
begin
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can save changes.'
      using errcode = '42501';
  end if;

  if expected_version is null or expected_version < 0
    or new_payload is null or pg_catalog.jsonb_typeof(new_payload) <> 'object' then
    raise exception 'Invalid collection payload or version.'
      using errcode = '22023';
  end if;

  if pg_catalog.strpos(pg_catalog.lower(pg_catalog.split_part(new_payload->>'CSV', E'\n', 1)), 'collection buy value') > 0 then
    raise exception 'Purchase prices must not be saved in the public collection. Reload the updated app.'
      using errcode = '22023';
  end if;
  if (new_payload->'META') ? 'privateWishlist' then
    raise exception 'The wishlist must not be saved in the public collection.' using errcode = '22023';
  end if;
  if (new_payload->'META') ? 'privateFavourites' then
    raise exception 'Favourites must not be saved in the public collection.' using errcode = '22023';
  end if;
  if (new_payload->'META') ? 'privateJournal' then
    raise exception 'The listening journal must not be saved in the public collection.' using errcode = '22023';
  end if;

  update public.collection_state
  set payload = new_payload,
      version = version + 1,
      updated_at = pg_catalog.now()
  where id = true and version = expected_version
  returning * into saved;

  if not found then
    raise exception 'The collection changed on another device. Reload before saving.'
      using errcode = '40001';
  end if;

  return saved;
end;
$$;

revoke all on function public.save_collection(bigint, jsonb) from public, anon;
grant execute on function public.save_collection(bigint, jsonb) to authenticated;

-- All replacements roll back together if any version check or validation fails.
create or replace function public.restore_collection(
  expected_version bigint,
  new_payload jsonb,
  private_restore jsonb
)
returns public.collection_state
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.collection_state;
begin
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can restore backups.' using errcode = '42501';
  end if;
  if private_restore is null or pg_catalog.jsonb_typeof(private_restore) <> 'object'
    or exists (select 1 from pg_catalog.jsonb_object_keys(private_restore) as field(key)
      where field.key not in ('wishlist', 'favourites', 'journal')) then
    raise exception 'Invalid private restore data.' using errcode = '22023';
  end if;
  saved := public.save_collection(expected_version, new_payload);
  if private_restore ? 'wishlist' then
    perform public.save_collection_wishlist(
      (private_restore->'wishlist'->>'expected_version')::bigint,
      private_restore->'wishlist'->'items');
  end if;
  if private_restore ? 'favourites' then
    perform public.save_collection_favourites(
      (private_restore->'favourites'->>'expected_version')::bigint,
      private_restore->'favourites'->'items');
  end if;
  if private_restore ? 'journal' then
    perform public.save_collection_journal(
      (private_restore->'journal'->>'expected_version')::bigint,
      private_restore->'journal'->'items');
  end if;
  return saved;
end;
$$;

revoke all on function public.restore_collection(bigint, jsonb, jsonb) from public, anon;
grant execute on function public.restore_collection(bigint, jsonb, jsonb) to authenticated;

-- Apply metadata changes against the version the browser loaded. The existing
-- full-snapshot save remains available for initial publication and old clients.
create or replace function public.save_collection_delta(
  expected_version bigint,
  new_fields jsonb,
  extra_changes jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_payload jsonb;
  extra jsonb;
  change record;
  removed text[];
  saved public.collection_state;
begin
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can save changes.' using errcode = '42501';
  end if;
  if expected_version is null or expected_version < 1
    or new_fields is null or pg_catalog.jsonb_typeof(new_fields) <> 'object'
    or new_fields ? 'EXTRA'
    or extra_changes is null or pg_catalog.jsonb_typeof(extra_changes) <> 'object' then
    raise exception 'Invalid collection delta or version.' using errcode = '22023';
  end if;

  select payload into current_payload from public.collection_state
  where id = true and version = expected_version for update;
  if not found then
    raise exception 'The collection changed on another device. Reload before saving.' using errcode = '40001';
  end if;
  extra := current_payload->'EXTRA';
  if extra is null or pg_catalog.jsonb_typeof(extra) <> 'object' then
    raise exception 'Invalid existing collection metadata.' using errcode = '22023';
  end if;

  for change in select key, value from pg_catalog.jsonb_each(extra_changes) loop
    if change.value = 'null'::jsonb then
      extra := extra - change.key;
    else
      if pg_catalog.jsonb_typeof(change.value) <> 'object'
        or pg_catalog.jsonb_typeof(change.value->'set') is distinct from 'object'
        or pg_catalog.jsonb_typeof(change.value->'remove') is distinct from 'array'
        or (extra ? change.key and pg_catalog.jsonb_typeof(extra->change.key) <> 'object')
        or exists (select 1 from pg_catalog.jsonb_array_elements(change.value->'remove') as item(value)
                   where pg_catalog.jsonb_typeof(item.value) <> 'string') then
        raise exception 'Invalid collection metadata delta.' using errcode = '22023';
      end if;
      select coalesce(pg_catalog.array_agg(item.value #>> '{}'), array[]::text[])
        into removed from pg_catalog.jsonb_array_elements(change.value->'remove') as item(value);
      extra := pg_catalog.jsonb_set(extra, array[change.key],
        (coalesce(extra->change.key, '{}'::jsonb) - removed) || (change.value->'set'), true);
    end if;
  end loop;

  saved := public.save_collection(expected_version, new_fields || pg_catalog.jsonb_build_object('EXTRA', extra));
  return pg_catalog.jsonb_build_object('version', saved.version);
end;
$$;

revoke all on function public.save_collection_delta(bigint, jsonb, jsonb) from public, anon;
grant execute on function public.save_collection_delta(bigint, jsonb, jsonb) to authenticated;

commit;
