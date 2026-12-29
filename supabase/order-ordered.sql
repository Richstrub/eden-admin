-- Eden: order list — mark an item "Ordered", and clear anything that's been on the list more than 30 days.
-- Run once in Supabase (SQL editor). Safe to run again.

alter table public.order_items add column if not exists ordered_at timestamptz;
alter table public.order_items add column if not exists ordered_by text not null default '';

-- the list now also clears items added more than 30 days ago (so it is no longer "stable")
create or replace function public.order_list() returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  if not public.order_can('add') then return jsonb_build_object('error', 'not_allowed'); end if;
  delete from public.order_items where added_at < now() - interval '30 days';
  return jsonb_build_object(
    'open', (select coalesce(jsonb_agg(to_jsonb(o) order by o.added_at), '[]'::jsonb) from public.order_items o where o.received_at is null),
    'received', (select coalesce(jsonb_agg(to_jsonb(o) order by o.received_at desc), '[]'::jsonb) from public.order_items o
                 where o.received_at > now() - interval '3 days'),
    'can_receive', public.order_can('receive'), 'can_delete', public.order_can('delete'), 'can_order', public.order_can('add'), 'me', public.hub_me());
end $$;
revoke all on function public.order_list() from public, anon;
grant execute on function public.order_list() to authenticated;

-- p_by: on the Hub (one shared login), the name typed in; everyone else is named from their own login
create or replace function public.order_ordered(p_id uuid, p_on boolean, p_by text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.order_can('add') then return jsonb_build_object('error', 'not_allowed'); end if;
  update public.order_items set
    ordered_at = case when p_on then now() else null end,
    ordered_by = case when not p_on then ''
                      when coalesce(public.staff_role() = 'hub', false) and length(trim(coalesce(p_by, ''))) > 0 then left(trim(p_by), 60)
                      else public.hub_me() end
  where id = p_id;
  return public.order_list();
end $$;
revoke all on function public.order_ordered(uuid, boolean, text) from public, anon;
grant execute on function public.order_ordered(uuid, boolean, text) to authenticated;
