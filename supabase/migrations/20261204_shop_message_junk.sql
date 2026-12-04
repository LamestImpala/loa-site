-- A junk filter for mail to orders@curiouserrecords.com.
--
-- /api/email-inbound now checks each new message (lib/admin/junk.ts). Mail
-- it takes for junk is still saved, with status 'junk' and the reason, but
-- stays off the Sell page's Conversations and is not copied to the admin's
-- mailbox; the Sell page's Junk view lists it with a "Not junk" button.
-- shop_sender_rules holds the admin's own calls: "Junk" on a conversation
-- blocks that address, "Not junk" allows it, and either one outranks the
-- filter's checks from then on.
--
-- Order of going live: apply this BEFORE the code in the same PR is
-- deployed. The new route writes junk_reason on every inbound message, so
-- without the column mail to orders@ would fail to save. The old code is
-- unaffected by this file: it never writes 'junk' and never reads rows
-- with that status.
--
-- Safe to run twice: every statement is idempotent.

-- ---------------------------------------------------------------------
-- shop_messages: one more status, and why the filter chose it.
-- ---------------------------------------------------------------------
alter table public.shop_messages
  add column if not exists junk_reason text;

alter table public.shop_messages
  drop constraint if exists shop_messages_status_check;
alter table public.shop_messages
  add constraint shop_messages_status_check
  check (status in ('new', 'read', 'replied', 'archived', 'junk'));

comment on column public.shop_messages.junk_reason is
  'Why an inbound message was filed as junk, in words for the admin; null for mail that is not junk.';

-- ---------------------------------------------------------------------
-- shop_sender_rules: the admin's call on one address. Read by
-- /api/email-inbound with the service role; written from the Sell page
-- under the admin's own token.
-- ---------------------------------------------------------------------
create table if not exists public.shop_sender_rules (
  email text primary key
    check (email = lower(email) and length(email) between 3 and 320),
  rule text not null check (rule in ('block', 'allow')),
  created_at timestamptz not null default now()
);

comment on table public.shop_sender_rules is
  'Senders the admin has ruled on for mail to orders@: block = always junk, allow = never junk.';

revoke all on public.shop_sender_rules from anon;
grant select, insert, update, delete on public.shop_sender_rules to authenticated;

alter table public.shop_sender_rules enable row level security;

drop policy if exists "admin full access to shop_sender_rules" on public.shop_sender_rules;
create policy "admin full access to shop_sender_rules" on public.shop_sender_rules
  for all to authenticated
  using ((select auth.jwt() ->> 'email') = 'brandoncgillihan@gmail.com')
  with check ((select auth.jwt() ->> 'email') = 'brandoncgillihan@gmail.com');

-- The same second-factor rule the admin's other tables carry
-- (20261125_admin_two_step.sql).
drop policy if exists "admin needs two-step sign-in" on public.shop_sender_rules;
create policy "admin needs two-step sign-in" on public.shop_sender_rules
  as restrictive for all to authenticated
  using ((select auth.jwt() ->> 'aal') = 'aal2')
  with check ((select auth.jwt() ->> 'aal') = 'aal2');
