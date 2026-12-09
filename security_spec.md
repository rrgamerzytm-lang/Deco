# Decors Firestore Security Specification

## Data Invariants
1. A customer `users/{userId}` document belongs exclusively to `request.auth.uid == userId` and contains no role/admin fields.
2. Admin privileges are NEVER controlled by client-editable `users` fields or unverified email strings; `isAdmin()` checks `admins/{request.auth.uid}`, `request.auth.token.admin == true`, or verified bootstrap email (`rrxoaky@gmail.com` with `email_verified == true`).
3. Hidden products (`hidden == true`) are unreadable to non-admins.
4. An order (`orders/{orderId}`), its `orderItems/{itemId}`, and its `fulfillmentRecords/{recordId}` can only be read by the owning customer (`userId == request.auth.uid`) or an admin.
5. Customers can only create orders in `status: "order_received"` and `paymentStatus: "pending"` with `confirmedAt == null`. Customers can NEVER self-confirm orders or modify payment statuses/timestamps in Firestore; only admins or verified server verification workflows can update payment status.
6. Once an order reaches terminal state (`completed` or `failed_refunded`), customers cannot update it.
7. `paymentInvoices/{invoiceId}` contains no private wallet keys; customers can only read their own invoices, and only admins can write/update them.
8. `paymentAuditLogs/{logId}` is append-only (no update/delete) and readable/creatable only by admins.
9. Customers can only create `reviews/{reviewId}` with `status: "pending"` and `verifiedPurchase: false` (verified purchases require an existing non-test confirmed order owned by the user, or admin verification).
10. Public readers can ONLY read/list `reviews` where `status == "approved"`.
11. Customers can only read/create their own `supportTickets` (`userId == request.auth.uid`) in `status: "open"` without setting `adminReply`.
12. `apiSyncLogs` and `syncState` writes are strictly restricted to admins.

## Dirty Dozen Adversarial Payloads
1. **Self-Admin Promotion**: Authenticated non-admin writes `/admins/{uid}` -> `PERMISSION_DENIED`.
2. **Email Spoofing**: User with `email: "rrxoaky@gmail.com"` and `email_verified: false` accesses `/admin` data -> `PERMISSION_DENIED`.
3. **Ghost Field Injection on User**: User writes `{ uid, email, displayName, isAdmin: true, createdAt, updatedAt }` to `/users/{uid}` -> `PERMISSION_DENIED` (`hasOnly` rejects).
4. **Cross-User PII Read**: Customer A calls `getDoc` on `/users/{customerB}` -> `PERMISSION_DENIED`.
5. **Blanket List Scraping on Orders**: Customer A queries `/orders` without `where('userId', '==', uid)` -> `PERMISSION_DENIED`.
6. **Client Payment Self-Confirmation Forgery**: Customer updates `/orders/{id}` setting `paymentStatus: "confirmed"`, `status: "awaiting_fulfillment"`, or `confirmedAt` -> `PERMISSION_DENIED`.
7. **Post-Terminal Tampering**: Customer updates order after `status == "completed"` -> `PERMISSION_DENIED`.
8. **Invoice & Timestamp Forgery**: Customer writes or mutates `/paymentInvoices/{invoiceId}` or `/paymentAuditLogs/{logId}` -> `PERMISSION_DENIED`.
9. **Hidden Product Leak**: Unauthenticated visitor queries `/products` without `where('hidden', '==', false)` -> `PERMISSION_DENIED`.
10. **Admin Reply Forgery on Ticket**: Customer updates `adminReply` or `status` on `/supportTickets/{id}` -> `PERMISSION_DENIED`.
11. **ID Poisoning**: Write to `/orders/` with 200-char or special-character document ID -> `PERMISSION_DENIED`.
12. **Client Timestamp Forgery**: Create order with backdated `createdAt` (`!= request.time`) -> `PERMISSION_DENIED`.
