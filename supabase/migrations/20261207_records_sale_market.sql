-- The market a record sold into: Discogs and eBay prices as the daily price
-- run last saw them before the sale, kept on the record so the admin can
-- set a sold price against what the same record was going for.
--
-- market_snapshots already holds a row per record per day, but only while
-- the record is for sale. A trigger copies the newest one at or before the
-- sale onto records.sale_market when sold turns true, whichever path marks
-- it (the sale desk, the catalog checkbox, the PayPal webhook), and clears
-- it when a sale is undone. Past sales are filled in from history below.
--
-- Additive: the admin reads it with select("*") and shows nothing while it
-- is null, so the code can ship before or after this is applied. Admin
-- only: anon's column grants (20260916_records_anon_column_grants.sql) do
-- not include it.

alter table public.records
  add column if not exists sale_market jsonb;

comment on column public.records.sale_market is
  'Copy of the newest market_snapshots row at or before the sale (snapped_on, suggested, lowest, lowest_plausible, for_sale, want, have, ebay_lowest, ebay_median, ebay_count, ebay_exact). Set by records_sale_market when sold turns true; null when unsold or never snapshotted.';

create or replace function public.sale_market_for(rid bigint, sold_on timestamptz)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select jsonb_build_object(
    'snapped_on', m.snapped_on,
    'suggested', m.suggested,
    'lowest', m.lowest,
    'lowest_plausible', m.lowest_plausible,
    'for_sale', m.for_sale,
    'want', m.want,
    'have', m.have,
    'ebay_lowest', m.ebay_lowest,
    'ebay_median', m.ebay_median,
    'ebay_count', m.ebay_count,
    'ebay_exact', m.ebay_exact
  )
  from public.market_snapshots m
  where m.record_id = rid
    and m.snapped_on <= (sold_on at time zone 'UTC')::date
  order by m.snapped_on desc
  limit 1;
$function$;

create or replace function public.capture_sale_market()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if new.sold and (tg_op = 'INSERT' or not old.sold) then
    -- Never let the lookup stop a sale from saving.
    begin
      new.sale_market := public.sale_market_for(new.id, coalesce(new.sold_at, now()));
    exception when others then
      new.sale_market := null;
    end;
  elsif not new.sold then
    new.sale_market := null;
  end if;
  return new;
end;
$function$;

-- Trigger functions aren't for calling directly (as in lock_down_trigger_functions).
revoke execute on function public.capture_sale_market() from public, anon, authenticated;
revoke execute on function public.sale_market_for(bigint, timestamptz) from public, anon, authenticated;

drop trigger if exists records_sale_market on public.records;
create trigger records_sale_market
  before insert or update of sold on public.records
  for each row execute function public.capture_sale_market();

-- Past sales, from the snapshots kept since July. Touches no price, so the
-- price-history triggers do nothing, and leaves updated_at alone.
update public.records
   set sale_market = public.sale_market_for(id, coalesce(sold_at, updated_at))
 where sold and sale_market is null;
