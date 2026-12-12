-- Weekend bundle deal.
--
-- 10% off an order of 4 or more records, during a window of days the admin
-- sets on the Settings page. Listed prices never change: the deal is one
-- amount off the request, saved here so the saved request matches the total
-- the shop showed the buyer. The rule lives in lib/bundle-deal.ts too;
-- change the two together.
--
-- Order: either is safe. Before this runs, the shop finds no bundle_deal
-- setting and shows no deal, and the Settings page says the row is missing,
-- so the deal can't be switched on. After it runs and before the code is
-- live, the setting is blank, so the trigger takes nothing off. Suggested:
-- apply after the code is live, then switch the deal on in Settings.
--
-- Safe to run twice (add column if not exists, create or replace, insert on
-- conflict do nothing).

-- ---------------------------------------------------------------------
-- 1. What the deal took off a request. 0 when it didn't apply, and on
--    every request saved before this migration.
-- ---------------------------------------------------------------------
alter table public.order_requests
  add column if not exists bundle_deal numeric not null default 0;

comment on column public.order_requests.bundle_deal is
  'Weekend bundle deal taken off this request (10% of its records when it had 4 or more and arrived inside settings.bundle_deal''s window, Phoenix time). Set by validate_order_request; total = subtotal - bundle_deal + shipping.';

-- ---------------------------------------------------------------------
-- 2. validate_order_request, replaced whole from
--    20261123_order_request_limits.sql. Two changes, everything else as
--    it was:
--
--    a. It also sums the records' prices (posters and gear left out).
--    b. It reads settings.bundle_deal and, inside the window, sets
--       bundle_deal and takes it off the total. Phoenix has no daylight
--       saving, so the day turns at 07:00 UTC all year, the same day
--       todayInPhoenix() in lib/shipping-pause.ts gives.
--
--    Keep 5 and 3 in sync with lib/order-request-db.ts, the shipping rule
--    with shippingFor() in lib/items.ts, and the deal with
--    lib/bundle-deal.ts (DEAL_MIN_RECORDS, DEAL_PERCENT).
-- ---------------------------------------------------------------------
create or replace function public.validate_order_request()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  valid_ids bigint[];
  snap jsonb; sub numeric; n int;
  n_records int; n_posters int;
  record_sub numeric;
  deal_cfg jsonb; deal_from date; deal_until date;
  deal numeric := 0;
begin
  -- one request at a time: the counts below must see every earlier one
  perform pg_advisory_xact_lock(hashtext('public.order_requests insert'));

  -- flood backstop: at most 120 requests per trailing hour, shop-wide
  if (select count(*) from public.order_requests
      where created_at > now() - interval '1 hour') >= 120 then
    raise exception 'rate limited';
  end if;

  -- per visitor: at most 5 per trailing hour for one hashed IP. Rows
  -- without a hash (the admin's pasted DMs) are not counted.
  if new.ip_hash is not null
     and (select count(*) from public.order_requests
          where ip_hash = new.ip_hash
            and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'rate limited';
  end if;

  select array_agg(distinct id) into valid_ids from unnest(new.record_ids) as id;
  if array_length(valid_ids, 1) > 40 then raise exception 'too many records'; end if;

  -- keep only ids that exist, are listed, and not sold (holds do NOT block);
  -- records first, then posters, then gear, the order bundleBreakdown prints
  select array_agg(r.id order by
           case r.kind when 'record' then 0 when 'poster' then 1 else 2 end, r.artist, r.title),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'kind', r.kind, 'artist', r.artist, 'title', r.title,
           'media', r.media, 'sleeve', r.sleeve, 'condition', r.condition, 'price', r.price
         ) order by
           case r.kind when 'record' then 0 when 'poster' then 1 else 2 end, r.artist, r.title),
           '[]'::jsonb),
         coalesce(sum(r.price), 0), count(*),
         count(*) filter (where r.kind = 'record'),
         count(*) filter (where r.kind = 'poster'),
         coalesce(sum(r.price) filter (where r.kind = 'record'), 0)
    into valid_ids, snap, sub, n, n_records, n_posters, record_sub
  from public.records r
  where r.id = any(valid_ids) and r.listed and not r.sold;

  if n = 0 then raise exception 'no valid records'; end if;

  -- Channel: the shop form sets email; everything else is a Reddit DM.
  new.channel := coalesce(nullif(trim(new.channel), ''), 'reddit');
  if new.channel not in ('reddit', 'email') then new.channel := 'reddit'; end if;

  -- Optional Reddit username: strip a leading u/ or /u/, then keep it only
  -- if it looks like a real handle (Reddit allows 3-20 of [A-Za-z0-9_-]).
  new.buyer_username := nullif(
    regexp_replace(trim(coalesce(new.buyer_username, '')), '^/?u/', ''), '');
  if new.buyer_username is not null
     and new.buyer_username !~ '^[A-Za-z0-9_-]{1,20}$' then
    new.buyer_username := null;
  end if;

  -- Email-form contact details: trimmed, bounded, email lowercased and
  -- shape-checked. An email request without a usable address is refused.
  new.buyer_name := nullif(left(trim(coalesce(new.buyer_name, '')), 80), '');
  new.buyer_email := nullif(lower(trim(coalesce(new.buyer_email, ''))), '');
  if new.buyer_email is not null
     and new.buyer_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    new.buyer_email := null;
  end if;
  if new.channel = 'email' and new.buyer_email is null then
    raise exception 'email required';
  end if;
  -- per address: at most 3 per trailing day, so the confirmation email
  -- can't be used to pester one inbox
  if new.buyer_email is not null
     and (select count(*) from public.order_requests
          where buyer_email = new.buyer_email
            and created_at > now() - interval '1 day') >= 3 then
    raise exception 'rate limited';
  end if;
  new.message := nullif(left(trim(coalesce(new.message, '')), 1000), '');

  new.record_ids := valid_ids;
  new.items      := snap;
  new.subtotal   := sub;
  -- keep in sync with lib/items.ts shippingFor(): records $6 for 1-2, free
  -- on 3+; posters a flat $12 tube for any number; gear quoted separately.
  new.shipping   := (case when n_records = 0 or n_records >= 3 then 0 else 6 end)
                  + (case when n_posters > 0 then 12 else 0 end);

  -- Weekend bundle deal: keep in sync with lib/bundle-deal.ts. While
  -- settings.bundle_deal holds a window ({"from": "YYYY-MM-DD", "until":
  -- "YYYY-MM-DD"}) and today in Phoenix falls inside it, an order of 4 or
  -- more records takes 10% off the records (posters and gear neither
  -- count nor get it). A blank or malformed value means no deal and never
  -- blocks a request.
  begin
    select nullif(trim(s.value), '')::jsonb into deal_cfg
      from public.settings s where s.key = 'bundle_deal';
    deal_from  := (deal_cfg ->> 'from')::date;
    deal_until := (deal_cfg ->> 'until')::date;
  exception when others then
    deal_from := null;
    deal_until := null;
  end;
  if deal_from is not null and deal_until is not null
     and (now() at time zone 'America/Phoenix')::date between deal_from and deal_until
     and n_records >= 4 then
    deal := round(record_sub * 0.10, 2);
  end if;

  new.bundle_deal := deal;
  new.total      := new.subtotal - new.bundle_deal + new.shipping;
  new.status     := 'new';
  new.created_at := now();
  new.updated_at := now();
  return new;
end;
$function$;


-- ---------------------------------------------------------------------
-- 3. The switch. settings has no INSERT policy (the admin can only UPDATE
--    existing keys, and anon reads them), so the row is seeded here, like
--    shipping_pause. '' = off. Last, so the switch only exists once the
--    trigger above knows the deal.
-- ---------------------------------------------------------------------
insert into public.settings (key, value)
values ('bundle_deal', '')
on conflict (key) do nothing;
