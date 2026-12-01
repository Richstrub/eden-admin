-- Eden staff site: Inventory → Vendors (rep, phone, email, ordering link, account #, order and delivery days, minimum, notes).
-- Run AFTER supabase/inventory-costing.sql. Paste into Supabase > SQL Editor > New query and click Run. Safe to run more than once.
-- One object keyed by vendor name: { "Sysco": { "rep": "...", "phone": "...", ... }, ... }. Renaming a vendor on the site moves its details.
alter table public.inventory_settings add column if not exists vendors jsonb not null default '{}'::jsonb;
