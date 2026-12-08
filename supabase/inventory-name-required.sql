-- Eden inventory: every item must have a name.
-- Deletes any item with a blank name, then makes the database refuse new ones.
delete from public.inventory_items where coalesce(btrim(name), '') = '';
alter table public.inventory_items drop constraint if exists inventory_items_name_required;
alter table public.inventory_items add constraint inventory_items_name_required check (btrim(name) <> '');
