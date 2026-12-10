-- Which Reddit post a shop visit came from. Every copied post gets a short
-- tag, its shop links carry it as utm_campaign, and the visit that lands
-- through one stores it. The admin's Reddit page counts visitors per post
-- from the pair.
--
-- Apply BEFORE the code that writes these columns is live: saving a copied
-- post (and the price hold on it) fails without reddit_posts.tag. Both are
-- empty additions, so the code already live keeps working.

alter table public.reddit_posts
  add column if not exists tag text
    check (tag ~ '^[a-z0-9-]{1,40}$');

comment on column public.reddit_posts.tag is
  'utm_campaign on this post''s shop links, e.g. 1206-k3f9. Null for posts copied before tags, and for update repastes (they reuse the parent''s).';

create unique index if not exists reddit_posts_tag_key
  on public.reddit_posts (tag);

alter table public.shop_visits
  add column if not exists campaign text
    check (campaign ~ '^[a-z0-9-]{1,40}$');

comment on column public.shop_visits.campaign is
  'The tag of the Reddit post whose link the session landed through (reddit_posts.tag), on the landing page only.';
