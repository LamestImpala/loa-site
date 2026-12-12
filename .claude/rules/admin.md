---
paths:
  - "app/admin/**"
  - "lib/admin/**"
---

# Admin rules

- Local development uses the production database. Any save, tick or upload in the local admin is a real change on the live shop.
- Do not click or script-click save controls when checking work. Many write on one click, a blur or a file choice (the Shown tick box, Junk, photo upload, Seal box, Send invoice). Verify writes with unit tests in `lib/admin/*.test.ts`.
- Opening the local admin already runs the automatic PayPal check, and sending from it sends real email. Never send from local.
- The admin runs on the Late Onset Audiophile host. Links from the admin to the shop must be absolute; links to the admin in emails use `ADMIN_URL` (`lib/hosts.ts`).
- Every sale path goes through `placeOrder` (`lib/admin/orders-db.ts`); mark-sold goes through `markSold` (`lib/admin/sales-db.ts`). Never re-derive a sale from buyer names.
- Combined orders are linked, not merged (`orders.combined_into`). Anything "per sale" goes through `saleGroups`, `saleShipping` and `saleInvite` in `lib/admin/combined.ts`. Money and shipping stay per order.
- Never change a record's list price for a deal. Use `records.negotiated_price`, and `orders.credit` for a credit.
- "Has it left?" means `shipments.sent_at`, not a tracking number. A labeled box can sit in the house for days.
- Shipping rates live in `shippingFor()` (`lib/items.ts`) and in the `validate_order_request` trigger. Change both together.
- Put rules in `lib/admin/` as pure functions with a test beside them; put database writes in a `*-db.ts` file. Screens under `app/admin/_*/` call them.
- Shared state and write actions come from `useAdmin()` (`app/admin/_shell/admin-provider.tsx`). Reuse its actions; do not write a second path to the same table.
- Admin API routes call `requireAdmin` and job routes call `authorizeJob` (`lib/job-auth.ts`). Do not add a route without one of them.

Read `docs/admin.md` for the screens and `docs/orders-and-shipping.md` for orders, PayPal, labels and delivery before changing this code.
