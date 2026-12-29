-- Eden staff site: Financials → Invoices (bills, purchases without an invoice, automatic payments, chart of accounts).
-- Run AFTER supabase/invoices.sql. Paste into Supabase > SQL Editor > New query and click Run. Safe to run more than once.
--
-- inventory_invoices  gets: account (for lines not tied to an inventory item), due date, paid date and how it was paid, a note
-- fin_bills           bills that aren't for the inventory (utilities, repairs…) and purchases with no invoice (Amazon…)
-- fin_autopay         automatic payments from the bank account (rent, loan, insurance…), monthly, weekly or yearly
-- fin_accounts        the chart of accounts: cost of goods (food, beverage, paper) and expenses
-- fin_bank_recs       monthly bank reconciliations (the statement as read, and what each line matched)
-- fin_bank_rules      bank descriptions that are always the same thing (transfers, an account)
-- All of it is the Owner's, like the rest of Financials (inventory invoices stay with the inventory's people too).

alter table public.inventory_invoices add column if not exists account     text not null default '';
alter table public.inventory_invoices add column if not exists due_date    date;
alter table public.inventory_invoices add column if not exists paid_at     date;
alter table public.inventory_invoices add column if not exists paid_method text not null default '';
alter table public.inventory_invoices add column if not exists paid_ref    text not null default '';
alter table public.inventory_invoices add column if not exists note        text not null default '';

create table if not exists public.fin_bills (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null default 'bill',        -- 'bill' (has an invoice) or 'purchase' (no invoice: Amazon, a store…)
  vendor      text not null default '',
  invoice_no  text not null default '',
  bill_date   date not null default current_date,
  due_date    date,
  total       numeric not null default 0,
  account     text not null default 'other',
  splits      jsonb not null default '[]'::jsonb,  -- [{account, amount}] when one bill goes to several accounts
  lines       jsonb not null default '[]'::jsonb,  -- what the scan read, kept for reference
  paid_at     date,
  paid_method text not null default '',
  paid_ref    text not null default '',            -- check number, last 4 of the card…
  note        text not null default '',
  source      text not null default '',
  created_by  text not null default '',
  created_at  timestamptz not null default now()
);
create index if not exists fin_bills_date on public.fin_bills (bill_date desc);

create table if not exists public.fin_autopay (
  id          uuid primary key default gen_random_uuid(),
  vendor      text not null default '',
  amount      numeric not null default 0,
  account     text not null default 'other',
  freq        text not null default 'monthly',     -- 'monthly' (day = day of the month), 'weekly' (day = 0 Sunday … 6 Saturday), 'yearly' (on start_date's day)
  day         int not null default 1,
  start_date  date not null default current_date,
  end_date    date,
  method      text not null default 'Bank account',
  amounts     jsonb not null default '{}'::jsonb,  -- {"2026-12-01": 412.18}: what one payment actually came to, when it varies
  note        text not null default '',
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table if not exists public.fin_accounts (
  id      text primary key,
  name    text not null,
  grp     text not null default 'expense',   -- 'food', 'bev', 'paper' (cost of goods) or 'expense'
  sort    int not null default 100,
  active  boolean not null default true
);
insert into public.fin_accounts (id, name, grp, sort) values
  ('food', 'Food cost', 'food', 1), ('bev', 'Beverage cost', 'bev', 2), ('paper', 'Paper & packaging', 'paper', 3),
  ('rent', 'Rent', 'expense', 10), ('utilities', 'Utilities (gas, electric, water)', 'expense', 11), ('phone', 'Phone & internet', 'expense', 12),
  ('repairs', 'Repairs & maintenance', 'expense', 13), ('smallwares', 'Smallwares & kitchen supplies', 'expense', 14), ('cleaning', 'Cleaning supplies', 'expense', 15),
  ('linen', 'Linen & laundry', 'expense', 16), ('trash', 'Trash & recycling', 'expense', 17), ('delivery', 'Delivery & fuel charges', 'expense', 18),
  ('marketing', 'Marketing & advertising', 'expense', 19), ('software', 'Software & subscriptions', 'expense', 20), ('insurance', 'Insurance', 'expense', 21),
  ('professional', 'Accounting & legal', 'expense', 22), ('licenses', 'Licenses & permits', 'expense', 23), ('bankfees', 'Bank fees', 'expense', 24),
  ('office', 'Office supplies', 'expense', 25), ('equipment', 'Equipment', 'expense', 26), ('decor', 'Flowers & decor', 'expense', 27),
  ('other', 'Other', 'expense', 99)
on conflict (id) do nothing;

-- rent was a fixed $6,000 on the 1st in Financials: it's an automatic payment now. $6,000 through November 2026,
-- then $4,000 from December 1, 2026.
insert into public.fin_autopay (vendor, amount, account, freq, day, start_date, end_date, method, note)
select 'Rent', 6000, 'rent', 'monthly', 1, date '2019-01-01', date '2026-11-30', 'Bank account (ACH)', 'Bill pay'
where not exists (select 1 from public.fin_autopay where account = 'rent');
update public.fin_autopay set end_date = date '2026-11-30'
where account = 'rent' and amount = 6000 and end_date is null;
insert into public.fin_autopay (vendor, amount, account, freq, day, start_date, method, note)
select 'Rent', 4000, 'rent', 'monthly', 1, date '2026-12-01', 'Bank account (ACH)', 'Bill pay'
where not exists (select 1 from public.fin_autopay where account = 'rent' and amount = 4000);

-- Invoices → Reconcile bank account: each month's statement as read, and what each of its lines was matched to
create table if not exists public.fin_bank_recs (
  id           uuid primary key default gen_random_uuid(),
  account      text not null default '',          -- last 4 of the bank account
  period_start date,
  period_end   date not null,
  statement    jsonb not null default '{}'::jsonb, -- balances and every line, as read from the statement
  matches      jsonb not null default '{}'::jsonb, -- line key → {t: 'inv'|'bill'|'auto'|'skip', id, label}
  status       text not null default 'open',      -- 'open' or 'done'
  done_at      timestamptz,
  updated_at   timestamptz not null default now(),
  unique (account, period_end)
);
-- "always": a bank description that's always the same thing (a transfer, or an account for purchases)
create table if not exists public.fin_bank_rules (
  id       uuid primary key default gen_random_uuid(),
  pattern  text not null unique,                   -- the description, cleaned (lower case, no numbers)
  action   text not null default 'skip',          -- 'skip' (not an expense: label says what) or 'account'
  label    text not null default '',
  account  text not null default '',
  vendor   text not null default ''
);
alter table public.fin_bank_recs enable row level security;
alter table public.fin_bank_rules enable row level security;
revoke all on public.fin_bank_recs, public.fin_bank_rules from anon;
grant select, insert, update, delete on public.fin_bank_recs, public.fin_bank_rules to authenticated;
drop policy if exists "owner" on public.fin_bank_recs;
create policy "owner" on public.fin_bank_recs for all to authenticated using (public.staff_role() = 'owner') with check (public.staff_role() = 'owner');
drop policy if exists "owner" on public.fin_bank_rules;
create policy "owner" on public.fin_bank_rules for all to authenticated using (public.staff_role() = 'owner') with check (public.staff_role() = 'owner');

alter table public.fin_bills enable row level security;
alter table public.fin_autopay enable row level security;
alter table public.fin_accounts enable row level security;
revoke all on public.fin_bills, public.fin_autopay, public.fin_accounts from anon;
grant select, insert, update, delete on public.fin_bills, public.fin_autopay, public.fin_accounts to authenticated;
drop policy if exists "owner" on public.fin_bills;
create policy "owner" on public.fin_bills for all to authenticated using (public.staff_role() = 'owner') with check (public.staff_role() = 'owner');
drop policy if exists "owner" on public.fin_autopay;
create policy "owner" on public.fin_autopay for all to authenticated using (public.staff_role() = 'owner') with check (public.staff_role() = 'owner');
drop policy if exists "owner" on public.fin_accounts;
create policy "owner" on public.fin_accounts for all to authenticated using (public.staff_role() = 'owner') with check (public.staff_role() = 'owner');
