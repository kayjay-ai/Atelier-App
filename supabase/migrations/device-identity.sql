-- =============================================================================
-- Device identity: one b2b_devices row per physical tablet per store, found
-- again by the tablet's own identifier, so the same tablet keeps the same
-- 6-digit device code across sign-ins, app resets and reinstalls.
--
--   hardware_id  the tablet's identifier:
--                  Android  Settings.Secure.ANDROID_ID (same until a factory
--                           reset or a change of app-signing key)
--                  iOS/iPad identifierForVendor (IDFV), kept in the Keychain
--                           so it survives a reinstall even when iOS resets
--                           the IDFV
--                  web      a random id kept in the browser
--   id_source    where hardware_id came from: 'android_id' | 'ios_idfv' | 'install_random'
--   device_id    the row's UUID (unchanged; kept for reference)
--   device_code  the 6-digit label staff and admins read
--   device_key   the secret the heartbeat and API calls send (never shown)
--
-- The app calls register_store_device() on every sign-in / app start
-- (frontend/lib/device.ts):
--   1. a row of this store with this hardware_id   → that row (same code)
--   2. else the app's pre-update registration     → that row, now tagged
--      (legacy code + key, same store, untagged)
--   3. else                                       → a new row: new UUID,
--                                                   new unique code, new key
-- A tablet that signs in for a different store gets that store's own row.
--
-- Idempotent: safe to run more than once. The app falls back to its old
-- registration while this function is missing.
-- =============================================================================

alter table public.b2b_devices add column if not exists device_code   text;
alter table public.b2b_devices add column if not exists device_key    text;
alter table public.b2b_devices add column if not exists signed_out_at timestamptz;
alter table public.b2b_devices add column if not exists hardware_id   text;
alter table public.b2b_devices add column if not exists id_source     text;

alter table public.b2b_devices drop constraint if exists b2b_devices_id_source_check;
alter table public.b2b_devices add constraint b2b_devices_id_source_check
  check (id_source is null or id_source in ('android_id', 'ios_idfv', 'install_random'));

-- One row per tablet per store; and "which stores has this tablet been in".
create unique index if not exists b2b_devices_store_hardware_idx
  on public.b2b_devices (store_id, hardware_id) where hardware_id is not null;
create index if not exists b2b_devices_hardware_idx
  on public.b2b_devices (hardware_id) where hardware_id is not null;

-- device_code must be unique. Add the index only if the live table has no
-- unique index on device_code yet (it may have one under another name).
do $$
begin
  if not exists (
    select 1
      from pg_index i
      join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
     where i.indrelid = 'public.b2b_devices'::regclass
       and i.indisunique and i.indnatts = 1 and a.attname = 'device_code'
  ) then
    create unique index b2b_devices_device_code_idx on public.b2b_devices (device_code);
  end if;
end $$;

-- A 6-digit code ("000000"–"999999") no device has yet.
create or replace function public.b2b_free_device_code()
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_code text;
begin
  for i in 1..50 loop
    v_code := lpad(floor(random() * 1000000)::int::text, 6, '0');
    if not exists (select 1 from public.b2b_devices where device_code = v_code) then
      return v_code;
    end if;
  end loop;
  raise exception 'no free device code';
end;
$$;

create or replace function public.register_store_device(
  p_hardware_id text,
  p_id_source   text,
  p_device_name text default null,
  p_device_type text default null,
  p_platform    text default null,
  p_app_version text default null,
  p_legacy_code text default null,
  p_legacy_key  text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store  text;
  v_row    public.b2b_devices%rowtype;
  v_key    text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_is_new boolean := false;
begin
  v_store := public.store_for_user(auth.uid());
  if v_store is null then
    return jsonb_build_object('ok', false, 'error', 'not_store');
  end if;
  if p_hardware_id is null or p_hardware_id !~ '^[A-Za-z0-9._:-]{8,128}$'
     or p_id_source is null or p_id_source not in ('android_id', 'ios_idfv', 'install_random') then
    return jsonb_build_object('ok', false, 'error', 'bad_identifier');
  end if;

  -- 1. This tablet is already registered for this store.
  select * into v_row from public.b2b_devices
   where store_id = v_store and hardware_id = p_hardware_id
   for update;

  -- 2. Its registration from before this update (code + key it saved locally).
  if not found and p_legacy_code is not null and p_legacy_key is not null then
    select * into v_row from public.b2b_devices
     where store_id = v_store and hardware_id is null
       and device_code = p_legacy_code and device_key = p_legacy_key
     for update;
  end if;

  if found then
    update public.b2b_devices d
       set hardware_id  = p_hardware_id,
           id_source    = p_id_source,
           device_code  = coalesce(d.device_code, public.b2b_free_device_code()),
           device_key   = coalesce(d.device_key, v_key),
           device_name  = coalesce(d.device_name, left(p_device_name, 80)),
           device_type  = coalesce(left(p_device_type, 40), d.device_type),
           platform     = coalesce(left(p_platform, 40), d.platform),
           app_version  = coalesce(left(p_app_version, 40), d.app_version),
           last_user_id = auth.uid()
     where d.device_id = v_row.device_id
    returning * into v_row;
  else
    -- 3. A new tablet: new UUID (device_id default), code and key. A clash on
    -- the code is drawn again; a clash on the tablet (two sign-ins at once)
    -- returns the row the other call made.
    for attempt in 1..5 loop
      begin
        insert into public.b2b_devices
          (store_id, hardware_id, id_source, device_code, device_key, device_name,
           device_type, platform, app_version, last_user_id, first_seen_at)
        values
          (v_store, p_hardware_id, p_id_source, public.b2b_free_device_code(), v_key,
           left(p_device_name, 80), left(p_device_type, 40), left(p_platform, 40),
           left(p_app_version, 40), auth.uid(), now())
        returning * into v_row;
        v_is_new := true;
        exit;
      exception when unique_violation then
        select * into v_row from public.b2b_devices
         where store_id = v_store and hardware_id = p_hardware_id;
        exit when found;
      end;
    end loop;
    if v_row.device_id is null then
      return jsonb_build_object('ok', false, 'error', 'no_free_code');
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'device_id', v_row.device_id,
    'device_code', v_row.device_code,
    'device_key', v_row.device_key,
    'store_id', v_row.store_id,
    'device_status', v_row.status,
    'is_new', v_is_new
  );
end;
$$;

revoke execute on function public.b2b_free_device_code() from public, anon, authenticated;
revoke execute on function public.register_store_device(text, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.register_store_device(text, text, text, text, text, text, text, text) to authenticated, service_role;
