# RetailBridge MVP

A starter full-stack B2B wholesale marketplace for retailers and wholesalers.

## Included
- Public welcome page and product browsing
- Wholesaler and retailer registration
- Role-specific login using mobile number and password
- Unique shop username generated at registration
- Password hashing with bcrypt
- Wholesaler product creation and soft removal
- Retailer cart stored in browser local storage
- Server-side login/role enforcement for cart checkout and orders
- Multiple-wholesaler checkout split into separate orders
- Minimum quantity and stock validation
- Retailer address book
- Cash on delivery plus payment-method placeholders
- Wholesaler order status management
- Own-vehicle delivery scheduling and Rapido-provider placeholder

## Requirements
- Node.js 18+
- MySQL 8+

## Setup
1. Create the database:
   ```bash
   mysql -u root -p < database/schema.sql
   ```
2. Install packages:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env` and set your MySQL credentials and a strong SESSION_SECRET.
4. Start:
   ```bash
   npm run dev
   ```
5. Open http://localhost:3000

## Important MVP notes
- Payment methods UPI/online are selectable placeholders only. A real payment gateway (such as Razorpay) must be configured and verified server-side before accepting online payments.
- Rapido is not automatically connected. The MVP saves a Rapido provider selection. Real dispatch requires an authorized partner API, credentials, webhook handling and provider approval.
- Nearby listings are not distance-ranked yet. Add latitude/longitude fields, browser geolocation consent and a distance query to implement accurate nearby discovery. The welcome page currently explains this limitation rather than exposing private shop addresses.
- Add production hardening before deployment: HTTPS, secure session cookies, CSRF protection, rate limiting, input validation, logging, backups, privacy controls and admin moderation.
- For production, use a persistent session store (for example MySQL or Redis), not Express's in-memory session store.

## Main API
- `POST /api/auth/register`
- `POST /api/auth/login`
- `GET /api/auth/me`
- `POST /api/auth/logout`
- `GET /api/products`
- `GET/POST /api/products/mine` (GET only; wholesaler)
- `POST /api/products` (wholesaler)
- `PUT/DELETE /api/products/:id` (wholesaler)
- `GET/POST /api/addresses` (retailer)
- `POST /api/orders` (retailer)
- `GET /api/orders/mine` (retailer)
- `GET /api/orders/incoming` (wholesaler)
- `PATCH /api/orders/:id/status` (wholesaler)
- `PATCH /api/deliveries/:orderId` (wholesaler)
