-- Tourspillet Data Helper — app_state: brugerens log og indstillinger uden for browseren.
--
-- ER IKKE KØRT. Ejeren godkender og kører den selv (Supabase SQL-editor eller
-- `supabase db push`). Den kan køres flere gange, og den ændrer intet i de
-- eksisterende tabeller (kun de to app_state-tabeller og funktionen herunder).
--
-- Hvad: ét JSON-dokument pr. nøgle. Siden bruger kun nøglen 'tourspillet-log'
-- (beslutningsloggen, holdet og indstillingerne samlet i ét dokument).
-- Dokumentet gemmes som JSON-TEKST (ikke jsonb): jsonb sorterer nøglerne om, og
-- så ville sidens egen import se identiske logposter som "ændrede".
--
-- Adgang: tabellerne og funktionen bruges KUN fra serveren (api/log.ts) med
-- service-rollen. Row level security er slået TIL og der er bevidst INGEN
-- policies, så rollerne anon og authenticated ingen adgang har — heller ikke
-- hvis nogen finder projektets offentlige nøgle. Service-rollen går uden om
-- RLS, så den har ikke brug for en policy.
--
-- Samtidighed: `version` tælles op ved hver gemning. Serveren gemmer via
-- funktionen app_state_put, der i ÉN transaktion (1) kun opdaterer, hvis
-- versionen stadig er den, serveren flettede mod, (2) lægger den nye version i
-- historikken og (3) sletter historik ud over de seneste 50 versioner.
--
-- Rul tilbage: GET /api/log?history=1 viser versionerne; PUT /api/log med
-- { "restoreVersion": N } gør version N til en ny, nyeste version (historikken
-- bevares). Direkte i SQL: select data from tourspillet.app_state_history
-- where key = 'tourspillet-log' order by version desc;

create schema if not exists tourspillet;

create table if not exists tourspillet.app_state (
  key         text primary key,
  data        text not null,
  version     bigint not null check (version >= 1),
  updated_at  timestamptz not null default now(),
  updated_by  text
);

-- Hvis en tidligere udgave af denne fil allerede er kørt (data som jsonb), gøres kolonnen til tekst.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'tourspillet' and table_name = 'app_state' and column_name = 'data' and data_type = 'jsonb'
  ) then
    alter table tourspillet.app_state alter column data type text using data::text;
  end if;
end $$;

create table if not exists tourspillet.app_state_history (
  key       text not null,
  version   bigint not null check (version >= 1),
  data      text not null,
  saved_at  timestamptz not null default now(),
  saved_by  text,
  primary key (key, version)
);

comment on table tourspillet.app_state is
  'Ét dokument pr. nøgle (log, hold, indstillinger) som JSON-tekst. Kun service-rollen har adgang (RLS slået til uden policies).';
comment on column tourspillet.app_state.version is
  'Optimistisk lås: stiger med 1 ved hver gemning; gemning mod en forældet version afvises (serveren fletter igen).';
comment on column tourspillet.app_state.updated_by is
  'Enhedsmærkat fra klienten (fri tekst, kun til fejlfinding).';
comment on table tourspillet.app_state_history is
  'De seneste 50 gemte versioner pr. nøgle — så en fejl kan rulles tilbage. Kun service-rollen har adgang.';

alter table tourspillet.app_state enable row level security;
alter table tourspillet.app_state_history enable row level security;
-- Ingen "create policy" her. Det er meningen: ingen policy = ingen adgang for anon/authenticated.

-- Gem atomisk: compare-and-set + historik + oprydning. Returnerer den nye version, eller NULL hvis en anden
-- nåede at gemme først (så fletter serveren igen og prøver på ny).
create or replace function tourspillet.app_state_put(p_key text, p_expected bigint, p_data text, p_by text)
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_new bigint;
begin
  if p_expected = 0 then
    insert into tourspillet.app_state (key, data, version, updated_at, updated_by)
    values (p_key, p_data, 1, now(), p_by)
    on conflict (key) do nothing;
    if not found then
      return null;
    end if;
    v_new := 1;
  else
    update tourspillet.app_state
       set data = p_data, version = p_expected + 1, updated_at = now(), updated_by = p_by
     where key = p_key and version = p_expected;
    if not found then
      return null;
    end if;
    v_new := p_expected + 1;
  end if;
  insert into tourspillet.app_state_history (key, version, data, saved_at, saved_by)
  values (p_key, v_new, p_data, now(), p_by)
  on conflict (key, version) do update set data = excluded.data, saved_at = excluded.saved_at, saved_by = excluded.saved_by;
  delete from tourspillet.app_state_history where key = p_key and version <= v_new - 50;
  return v_new;
end;
$$;

-- Rettigheder: fjern alt fra de offentlige roller, giv service-rollen det den skal bruge.
revoke all on tourspillet.app_state, tourspillet.app_state_history from anon, authenticated;
revoke all on function tourspillet.app_state_put(text, bigint, text, text) from public, anon, authenticated;
grant usage on schema tourspillet to service_role;
grant select, insert, update on tourspillet.app_state to service_role;
grant select, insert, update, delete on tourspillet.app_state_history to service_role;
grant execute on function tourspillet.app_state_put(text, bigint, text, text) to service_role;

-- HUSK (uden for SQL): for at supabase-js kan tale til schemaet `tourspillet` skal det stå under
-- Project Settings -> Data API -> Exposed schemas. (Ingest-scriptet bruger allerede schemaet.)
