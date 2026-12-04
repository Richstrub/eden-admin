-- Eden staff site: Inventory → Wine list ↔ Square.
-- Run AFTER supabase/inventory.sql (it uses can_inventory and touch_row).
-- Paste into Supabase > SQL Editor > New query and click Run. Safe to run more than once.
--
-- One row ('current') holds the last Square item export dropped on the page and the matches
-- people confirmed (wine list ↔ Square bottle / glass, and what to do with Square-only items).
-- Inventory links are not kept here: they're saved on each inventory item (menu_refs).

create table if not exists public.wine_match (
  id         text primary key,
  data       jsonb not null default '{}'::jsonb,
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

grant select, insert, update, delete on public.wine_match to authenticated;
alter table public.wine_match enable row level security;

drop policy if exists "inventory team manages wine match" on public.wine_match;
create policy "inventory team manages wine match" on public.wine_match
  for all to authenticated using (public.can_inventory()) with check (public.can_inventory());

drop trigger if exists wine_match_touch on public.wine_match;
create trigger wine_match_touch before update on public.wine_match
  for each row execute function public.touch_row();
