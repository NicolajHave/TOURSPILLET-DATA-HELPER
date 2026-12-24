-- Rækkesikkerhed på de oprindelige tabeller i schemaet tourspillet.
-- Ingen policies: kun service-rollen (som går uden om RLS) har adgang, ligesom for app_state.
-- Kørt i projektet loge19 den 24/12-2026.
alter table tourspillet.teams enable row level security;
alter table tourspillet.riders enable row level security;
alter table tourspillet.games enable row level security;
alter table tourspillet.game_players enable row level security;
alter table tourspillet.rounds enable row level security;
alter table tourspillet.snapshots enable row level security;
alter table tourspillet.my_squad enable row level security;
alter table tourspillet.races enable row level security;
alter table tourspillet.race_stages enable row level security;
alter table tourspillet.results enable row level security;
alter table tourspillet.rider_links enable row level security;
