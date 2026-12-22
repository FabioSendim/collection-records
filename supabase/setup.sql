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

create table if not exists public.collection_journal_entries (
  id text primary key check (id ~ '^[0-9a-f]{32}$'),
  listened_at timestamptz not null,
  entry jsonb not null check (
    jsonb_typeof(entry) = 'object' and (entry->>'id') is not distinct from id
    and jsonb_typeof(entry->'key') is not distinct from 'string' and length(entry->>'key') between 1 and 1000 and length(btrim(entry->>'key')) > 0
    and jsonb_typeof(entry->'artist') is not distinct from 'string' and length(entry->>'artist') between 1 and 1000 and length(btrim(entry->>'artist')) > 0
    and jsonb_typeof(entry->'title') is not distinct from 'string' and length(entry->>'title') between 1 and 1000 and length(btrim(entry->>'title')) > 0
    and jsonb_typeof(entry->'at') is not distinct from 'string'
    and entry->>'at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
  )
);
create index if not exists collection_journal_entries_date
  on public.collection_journal_entries (listened_at desc, id desc);

-- Existing dates keep their IDs; rerunning setup cannot resurrect removed dates.
insert into public.collection_journal_entries (id, listened_at, entry)
  select item->>'id', (item->>'at')::timestamptz, item
  from public.collection_journal, jsonb_array_elements(items) as item
  on conflict (id) do nothing;
update public.collection_journal set items = '[]'::jsonb where items <> '[]'::jsonb;

create table if not exists public.collection_backups (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default clock_timestamp(),
  collection_version bigint not null,
  snapshot jsonb not null
);
alter table public.collection_journal_entries enable row level security;
alter table public.collection_backups enable row level security;
revoke all on public.collection_journal_entries, public.collection_backups from public, anon, authenticated;
grant select on public.collection_journal_entries, public.collection_backups to authenticated;
drop policy if exists collection_journal_entries_owner_read on public.collection_journal_entries;
create policy collection_journal_entries_owner_read on public.collection_journal_entries
  for select to authenticated using (auth.uid() = 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid);
drop policy if exists collection_backups_owner_read on public.collection_backups;
create policy collection_backups_owner_read on public.collection_backups
  for select to authenticated using (auth.uid() = 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid);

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
  perform pg_catalog.pg_advisory_xact_lock(610204);
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can save the journal.' using errcode = '42501';
  end if;
  if current_setting('collection.journal_restore',true) is distinct from 'yes' then
    raise exception 'The journal has been upgraded. Reload the updated app; bulk journal writes are only allowed during backup restoration.' using errcode = '22023';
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
  delete from public.collection_journal_entries where id is not null;
  insert into public.collection_journal_entries (id, listened_at, entry)
    select item->>'id', (item->>'at')::timestamptz, item from pg_catalog.jsonb_array_elements(new_items) as item;
  update public.collection_journal set items = '[]'::jsonb where id = true;
  saved.items := new_items;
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
  perform pg_catalog.pg_advisory_xact_lock(610204);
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
  perform pg_catalog.pg_advisory_xact_lock(610204);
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
  perform pg_catalog.pg_advisory_xact_lock(610204);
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
  perform pg_catalog.pg_advisory_xact_lock(610204);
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
  perform pg_catalog.pg_advisory_xact_lock(610204);
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can restore backups.' using errcode = '42501';
  end if;
  if private_restore is null or pg_catalog.jsonb_typeof(private_restore) <> 'object'
    or exists (select 1 from pg_catalog.jsonb_object_keys(private_restore) as field(key)
      where field.key not in ('wishlist', 'favourites', 'journal', 'prices')) then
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
    perform set_config('collection.journal_restore','yes',true);
    perform public.save_collection_journal(
      (private_restore->'journal'->>'expected_version')::bigint,
      private_restore->'journal'->'items');
    perform set_config('collection.journal_restore','no',true);
  end if;
  if private_restore ? 'prices' then
    perform public.save_collection_prices(
      (private_restore->'prices'->>'expected_version')::bigint,
      private_restore->'prices'->'prices');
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
  perform pg_catalog.pg_advisory_xact_lock(610204);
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

create or replace function public.change_collection_journal(
  expected_version bigint, added jsonb, removed jsonb
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  saved_version bigint;
begin
  perform pg_catalog.pg_advisory_xact_lock(610204);
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can change the journal.' using errcode = '42501';
  end if;
  if jsonb_typeof(added) is distinct from 'array' or jsonb_typeof(removed) is distinct from 'array'
    or jsonb_array_length(added) > 100 or jsonb_array_length(removed) > 100
    or exists (select 1 from jsonb_array_elements(removed) as item
      where jsonb_typeof(item) <> 'string' or item #>> '{}' !~ '^[0-9a-f]{32}$') then
    raise exception 'Invalid journal changes.' using errcode = '22023';
  end if;
  update public.collection_journal set version = version + 1
    where id = true and version = expected_version returning version into saved_version;
  if not found then
    raise exception 'The journal changed on another device. Reload before saving.' using errcode = '40001';
  end if;
  if exists (select 1 from jsonb_array_elements(added) as item
    join public.collection_journal_entries as existing on existing.id = item->>'id'
    where existing.entry <> item) then
    raise exception 'A journal entry changed on another device.' using errcode = '40001';
  end if;
  delete from public.collection_journal_entries where id in
    (select item #>> '{}' from jsonb_array_elements(removed) as item);
  insert into public.collection_journal_entries (id, listened_at, entry)
    select item->>'id', (item->>'at')::timestamptz, item from jsonb_array_elements(added) as item
    on conflict (id) do nothing;
  return jsonb_build_object('version', saved_version);
end;
$$;
revoke all on function public.change_collection_journal(bigint,jsonb,jsonb) from public, anon;
grant execute on function public.change_collection_journal(bigint,jsonb,jsonb) to authenticated;

create or replace function public.clear_collection_journal(expected_version bigint)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  saved_version bigint;
begin
  perform pg_catalog.pg_advisory_xact_lock(610204);
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can clear the journal.' using errcode = '42501';
  end if;
  if expected_version is null or expected_version < 0 then
    raise exception 'Invalid journal version.' using errcode = '22023';
  end if;
  update public.collection_journal set version = version + 1
    where id = true and version = expected_version returning version into saved_version;
  if not found then
    raise exception 'The journal changed on another device. Reload before clearing.' using errcode = '40001';
  end if;
  -- The primary key is non-null, and the predicate satisfies Supabase safe updates.
  delete from public.collection_journal_entries where id is not null;
  return jsonb_build_object('version', saved_version);
end;
$$;
revoke all on function public.clear_collection_journal(bigint) from public, anon;
grant execute on function public.clear_collection_journal(bigint) to authenticated;

create or replace function public.journal_page(
  search_text text, page_number integer, page_size integer, month_start timestamptz, month_end timestamptz
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  needle text;
  result jsonb;
begin
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can read the journal.' using errcode = '42501';
  end if;
  if search_text is null or length(search_text) > 200 or page_number is null or page_number < 0
    or page_size is null or page_size not between 1 and 100 or month_start is null or month_end is null or month_end <= month_start then
    raise exception 'Invalid journal page.' using errcode = '22023';
  end if;
  needle := regexp_replace(pg_catalog.normalize(lower(search_text),'NFD'), U&'[\0300-\036f]', '', 'g');
  with matches as (
    select id, listened_at, entry from public.collection_journal_entries
    where strpos(regexp_replace(pg_catalog.normalize(lower((entry->>'artist') || ' ' || (entry->>'title')),'NFD'),
      U&'[\0300-\036f]', '', 'g'), needle) > 0
  ), page as (
    select id, listened_at, entry from matches order by listened_at desc, id desc limit page_size offset page_number::bigint * page_size
  )
  select jsonb_build_object(
    'version', (select version from public.collection_journal where id = true),
    'total', (select count(*) from public.collection_journal_entries),
    'month_count', (select count(*) from public.collection_journal_entries where listened_at >= month_start and listened_at < month_end),
    'match_count', (select count(*) from matches),
    'items', coalesce((select jsonb_agg(entry order by listened_at desc,id desc) from page), '[]'::jsonb)
  ) into result;
  return result;
end;
$$;
revoke all on function public.journal_page(text,integer,integer,timestamptz,timestamptz) from public, anon;
grant execute on function public.journal_page(text,integer,integer,timestamptz,timestamptz) to authenticated;

create or replace function public.export_collection_journal()
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can export the journal.' using errcode = '42501';
  end if;
  return jsonb_build_object('version', (select version from public.collection_journal where id = true),
    'items', coalesce((select jsonb_agg(entry order by listened_at desc,id desc) from public.collection_journal_entries), '[]'::jsonb));
end;
$$;
revoke all on function public.export_collection_journal() from public, anon;
grant execute on function public.export_collection_journal() to authenticated;

create or replace function public.apply_collection_play(play_operation jsonb)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  journal_version bigint;
  added jsonb;
  removed jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(610204);
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can log plays.' using errcode = '42501';
  end if;
  if jsonb_typeof(play_operation) is distinct from 'object'
    or not (play_operation ? 'add' and play_operation ? 'remove')
    or jsonb_typeof(play_operation->'key') is distinct from 'string'
    or length(btrim(play_operation->>'key')) not between 1 and 1000
    or (play_operation->'add' <> 'null'::jsonb and play_operation->'remove' <> 'null'::jsonb) then
    raise exception 'Invalid play operation.' using errcode = '22023';
  end if;
  added := '[]'::jsonb; removed := '[]'::jsonb;
  if play_operation->'add' <> 'null'::jsonb then
    if play_operation->'add'->>'key' is distinct from play_operation->>'key' then
      raise exception 'The journal record does not match the play.' using errcode = '22023';
    end if;
    added := jsonb_build_array(play_operation->'add');
  end if;
  if play_operation->'remove' <> 'null'::jsonb then
    if not exists (select 1 from public.collection_journal_entries
      where id = play_operation->>'remove' and entry->>'key' = play_operation->>'key') then
      raise exception 'This journal entry is no longer available. Reload before undoing.' using errcode = '40001';
    end if;
    removed := jsonb_build_array(play_operation->'remove');
  end if;
  if added <> '[]'::jsonb or removed <> '[]'::jsonb then
    select version into journal_version from public.collection_journal where id = true;
    perform public.change_collection_journal(journal_version, added, removed);
  end if;
end;
$$;
revoke all on function public.apply_collection_play(jsonb) from public, anon, authenticated;

create or replace function public.save_collection_play(expected_version bigint, new_payload jsonb, play_operation jsonb)
returns public.collection_state language plpgsql security definer set search_path = ''
as $$
declare
  saved public.collection_state;
begin
  saved := public.save_collection(expected_version,new_payload);
  perform public.apply_collection_play(play_operation);
  return saved;
end;
$$;
revoke all on function public.save_collection_play(bigint,jsonb,jsonb) from public, anon;
grant execute on function public.save_collection_play(bigint,jsonb,jsonb) to authenticated;

create or replace function public.save_collection_play_delta(
  expected_version bigint, new_fields jsonb, extra_changes jsonb, play_operation jsonb
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  saved jsonb;
begin
  saved := public.save_collection_delta(expected_version,new_fields,extra_changes);
  perform public.apply_collection_play(play_operation);
  return saved;
end;
$$;
revoke all on function public.save_collection_play_delta(bigint,jsonb,jsonb,jsonb) from public, anon;
grant execute on function public.save_collection_play_delta(bigint,jsonb,jsonb,jsonb) to authenticated;

create or replace function public.capture_collection_backup()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  current_state public.collection_state;
  transaction_id text := pg_catalog.txid_current()::text;
begin
  perform pg_catalog.pg_advisory_xact_lock(610204);
  if current_setting('collection.backup_transaction',true) is not distinct from transaction_id then return new; end if;
  perform set_config('collection.backup_transaction',transaction_id,true);
  select * into current_state from public.collection_state where id = true;
  if current_state.payload is null then return new; end if;
  insert into public.collection_backups(collection_version,snapshot)
  select current_state.version, jsonb_build_object(
    'collection', current_state.payload,
    'prices', (select prices from public.collection_prices where id = true),
    'wishlist', (select items from public.collection_wishlist where id = true),
    'favourites', (select items from public.collection_favourites where id = true),
    'journal', coalesce((select jsonb_agg(entry order by listened_at desc,id desc) from public.collection_journal_entries), '[]'::jsonb));
  delete from public.collection_backups where id in
    (select id from public.collection_backups order by id desc offset 30);
  return new;
end;
$$;
revoke all on function public.capture_collection_backup() from public, anon, authenticated;
drop trigger if exists collection_state_backup on public.collection_state;
create trigger collection_state_backup before update on public.collection_state for each row execute function public.capture_collection_backup();
drop trigger if exists collection_prices_backup on public.collection_prices;
create trigger collection_prices_backup before update on public.collection_prices for each row execute function public.capture_collection_backup();
drop trigger if exists collection_wishlist_backup on public.collection_wishlist;
create trigger collection_wishlist_backup before update on public.collection_wishlist for each row execute function public.capture_collection_backup();
drop trigger if exists collection_favourites_backup on public.collection_favourites;
create trigger collection_favourites_backup before update on public.collection_favourites for each row execute function public.capture_collection_backup();
drop trigger if exists collection_journal_backup on public.collection_journal;
create trigger collection_journal_backup before update on public.collection_journal for each row execute function public.capture_collection_backup();

create or replace function public.restore_collection_backup(backup_id bigint, expected_versions jsonb)
returns public.collection_state language plpgsql security definer set search_path = ''
as $$
declare
  backup jsonb;
  saved public.collection_state;
begin
  perform pg_catalog.pg_advisory_xact_lock(610204);
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can restore snapshots.' using errcode = '42501';
  end if;
  select snapshot into backup from public.collection_backups where id = backup_id;
  if not found then raise exception 'This backup has expired. Reload the backup list.' using errcode = '22023'; end if;
  saved := public.restore_collection((expected_versions->>'collection')::bigint, backup->'collection', jsonb_build_object(
    'wishlist', jsonb_build_object('expected_version',expected_versions->'wishlist','items',backup->'wishlist'),
    'favourites', jsonb_build_object('expected_version',expected_versions->'favourites','items',backup->'favourites'),
    'journal', jsonb_build_object('expected_version',expected_versions->'journal','items',backup->'journal'),
    'prices', jsonb_build_object('expected_version',expected_versions->'prices','prices',backup->'prices')));
  return saved;
end;
$$;
revoke all on function public.restore_collection_backup(bigint,jsonb) from public, anon;
grant execute on function public.restore_collection_backup(bigint,jsonb) to authenticated;

create table if not exists public.collection_service_usage (
  service text primary key check (service in ('discogs', 'images', 'ai')),
  minute_start timestamptz not null,
  minute_used integer not null check (minute_used >= 0),
  day_start timestamptz not null,
  day_used integer not null check (day_used >= 0)
);
alter table public.collection_service_usage enable row level security;
revoke all on public.collection_service_usage from public, anon, authenticated;
grant select on public.collection_service_usage to authenticated;
drop policy if exists collection_service_usage_owner on public.collection_service_usage;
create policy collection_service_usage_owner on public.collection_service_usage for select to authenticated
  using (auth.uid() = 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid);

create or replace function public.consume_collection_quota(service_name text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  usage public.collection_service_usage;
  minute_limit integer;
  day_limit integer;
  minute_window timestamptz := date_trunc('minute', now());
  day_window timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  retry_after integer := 0;
begin
  if auth.uid() is distinct from 'e585fe35-5450-4588-b33a-0098fbf93415'::uuid then
    raise exception 'Only the collection owner can use server services.' using errcode = '42501';
  end if;
  case service_name
    when 'discogs' then minute_limit := 45; day_limit := 5000;
    when 'images' then minute_limit := 120; day_limit := 5000;
    when 'ai' then minute_limit := 10; day_limit := 200;
    else raise exception 'Unknown server service.' using errcode = '22023';
  end case;
  perform pg_catalog.pg_advisory_xact_lock(610205);
  insert into public.collection_service_usage values (service_name,minute_window,0,day_window,0)
    on conflict (service) do nothing;
  select * into usage from public.collection_service_usage where service = service_name;
  if usage.minute_start <> minute_window then usage.minute_used := 0; end if;
  if usage.day_start <> day_window then usage.day_used := 0; end if;
  if usage.minute_used >= minute_limit then
    retry_after := greatest(1,ceil(extract(epoch from minute_window + interval '1 minute' - now()))::integer);
  end if;
  if usage.day_used >= day_limit then
    retry_after := greatest(retry_after,ceil(extract(epoch from day_window + interval '24 hours' - now()))::integer);
  end if;
  if retry_after > 0 then return jsonb_build_object('allowed',false,'retry_after',retry_after); end if;
  update public.collection_service_usage set
    minute_start = minute_window, minute_used = usage.minute_used + 1,
    day_start = day_window, day_used = usage.day_used + 1
    where service = service_name;
  return jsonb_build_object('allowed',true,'retry_after',0);
end;
$$;
revoke all on function public.consume_collection_quota(text) from public, anon;
grant execute on function public.consume_collection_quota(text) to authenticated;

commit;
