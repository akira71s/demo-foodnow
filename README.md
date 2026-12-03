# demo-foodnow

A demo for the FoodNow × Accenture × Stripe proposal. A ¥2,300 order is split three ways after delivery: the restaurant, the courier, and FoodNow. It runs in Stripe's test environment, so no real money moves.

<img width="2784" height="1676" alt="image" src="https://github.com/user-attachments/assets/4804302e-7a73-46ed-9ded-f4c4aaade344" />


## Screens

| Screen       | URL                                    | What it shows                                                                               |
| ------------ | -------------------------------------- | ------------------------------------------------------------------------------------------- |
| Stage        | `/`                                    | The three screens below side by side (for presenting)                                       |
| Customer app | `/app`                                 | Menu → payment (card, PayPay, Apple Pay, Google Pay) → order tracking. FoodNow+ sign-up     |
| FoodNow Ops  | `/ops`                                 | Money flow, Radar result, Stripe fee, webhook log, Dashboard links, FoodNow+ status         |
| Partner app  | `/partner?role=restaurant` / `courier` | Connect sign-up, balance, next payout. The courier marks orders "Picked up" and "Delivered" |

- The FoodNow logo goes back to that screen's home.

## Demo flow (slide 5)

1. **Customer app:** pay ¥2,300 (test card `4242 4242 4242 4242`, or PayPay).
2. **Courier app:** "Picked up" → "Mark as delivered". Delivery creates the two transfers.
3. **Ops:** one payment, two transfers, ¥500 left with FoodNow. Links open the Stripe Dashboard.
4. **Restaurant app:** balance and next payout.

If time allows, join FoodNow+ from the banner in the customer app. After a non-member pays a delivery fee the pass would have covered, the order screen shows the same offer ("This delivery could have been ¥0"). In Ops, "Reset" clears the order list and "End (demo reset)" cancels FoodNow+, so the demo can start clean.

## Money flow (separate charges and transfers)

1. Each order creates one Checkout Session (`ui_mode: elements`, ¥2,300). The customer pays it in the app with the Payment Element, and the payment carries `transfer_group` = order number.
2. "Mark as delivered" in the courier app creates two Transfers: ¥1,500 to the restaurant (¥2,000 of food minus 25% commission) and ¥300 to the courier (the delivery fee).
3. ¥500 stays with FoodNow. Stripe's fee comes out of that, and Ops shows the net.
4. A cancellation before delivery is only a refund, because nothing has been transferred yet.

Notes:

- Each transfer is tied to the original payment with `source_transaction`. That lets it go out before the card payment settles, and the recipient's funds become available on the same day as the original payment. This is why partner balances show as pending.
- Prices and the split are calculated on the server ([server/menu.js](server/menu.js)). The client sends only item IDs and quantities.
- The "Picked up" and "Delivered" buttons in Ops are manual overrides. In production, the order service does the same work when the courier app reports the delivery.

## Payment architecture

The customer app is a web page, so it uses Stripe.js, not the mobile SDKs. The payment form is part of FoodNow's own checkout screen; the customer never leaves it for a card payment.

| Part                    | Stripe product                                                  | Where                                                   |
| ----------------------- | --------------------------------------------------------------- | ------------------------------------------------------- |
| Order payment           | Checkout Sessions API with `ui_mode: elements`                  | `createSession()` in [server/index.js](server/index.js) |
| Payment methods         | Payment Element, accordion layout with radio buttons            | `mountPaymentForm()` in [app.js](public/js/app.js)      |
| Payout split            | Connect, separate charges and transfers                         | `/api/orders/:id/deliver`                               |
| Partner accounts        | Connect Accounts v2 with Stripe-hosted sign-up                  | `/api/connect/:role/onboard`                            |
| FoodNow+ membership     | Billing subscription; the first invoice uses the same two forms | `/api/plus/subscribe`                                   |
| Payment status          | Webhooks, with an API read as fallback                          | `/webhook`, `syncPayment()`                             |
| Fraud check, Stripe fee | Radar result and balance transaction, read for Ops              | `/api/orders/:id/payment`                               |

How one order is paid:

```mermaid
sequenceDiagram
    participant App as Customer app (Stripe.js)
    participant Server as FoodNow server
    participant Stripe
    App->>Server: POST /api/orders (item IDs and quantities)
    Server->>Stripe: Create Checkout Session (line items, transfer_group = order number)
    Stripe-->>Server: client secret
    Server-->>App: order number, client secret
    App->>Stripe: initCheckoutElementsSdk, mount the Payment Element
    App->>Stripe: actions.confirm() when the customer pays
    Stripe-->>Server: webhook checkout.session.completed
    Server->>Stripe: Read the session and its payment
    Note over Server: Order marked paid, charge ID saved for the transfers
    App->>Server: Poll the order, show tracking
```

- The server sends each dish and the delivery fee as a line item, so the amount is never set by the client.
- Card, PayPay, and Apple Pay or Google Pay (where the device has them) are rows in one list, like the in-app Payment Element on mobile. The pay button pays with the chosen row; for a wallet it opens the wallet's sheet.
- A card payment finishes on the same screen (`redirect: 'if_required'`). PayPay leaves for PayPay's page and returns to the order's tracking screen.
- Stripe's fields are set to English (`locale: 'en'` on Stripe.js and on the Checkout Session), whatever the browser's language is.
- A Checkout Session needs the buyer's email. The demo has one consumer, so the server sends a fixed test address ([server/menu.js](server/menu.js)).
- A native iOS or Android app would use Stripe's mobile SDK instead. The closest match to this screen there is the embedded Payment Element, which also sits inside the app's own checkout screen.

## Setup

You need Node.js 22.9 or later, the [Stripe CLI](https://docs.stripe.com/stripe-cli) (for webhook forwarding), and a Stripe test environment for a Japanese account with Connect enabled.

```powershell
npm install
```

```powershell
Copy-Item .env.example .env
```

Put your **test-mode** keys (`sk_test_…` / `pk_test_…`) in `.env`. The server refuses to start with live keys.

```powershell
npm run demo
```

Open http://localhost:4242.

`npm run demo` starts the server and the Stripe CLI webhook forwarder together (Ctrl+C stops both). It takes the webhook signing secret from the CLI at startup, so you don't need to put it in `.env`. Without the Stripe CLI only the server starts, and payments are confirmed by reading the API.

### Restaurant and courier accounts (Connect)

Once, at the start, go through "Sign up with Stripe" in the partner app and complete Stripe's sign-up page with test data. Do this for both the restaurant and the courier.

- Accounts are created with Accounts v2 (Japan, Express dashboard, Stripe collects identity details and carries losses).
- The account IDs are saved in `data/store.json`. If you also put them in `RESTAURANT_ACCOUNT_ID` / `COURIER_ACCOUNT_ID` in `.env`, the same accounts are used even after `data/` is deleted.
- Test values for the sign-up page: corporate number `9000000000000`, phone `0000000000`, date of birth `1901-01-01`, address line 1 `address_full_match`, website `https://accessible.stripe.com`.

### Payment methods

The methods on the checkout screen are set in the Dashboard under **Settings → Payment methods**, not in code.

| Method                 | What it needs                                                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Card                   | On by default                                                                                                                                                         |
| PayPay                 | Turn it on in the Dashboard. In test mode you approve or decline on Stripe's test page. Live use needs PayPay's review                                                |
| Apple Pay / Google Pay | Turn them on in the Dashboard, then serve the demo over HTTPS and register the domain (see "Serve over HTTPS" below)                                                  |
| Link                   | On by default. In a browser signed in to Link, your saved email and card appear. To keep them off a shared screen, turn Link off in the Dashboard or sign out of Link |

FoodNow+ sign-up is card only (PayPay can't be used for subscriptions).

## FoodNow+ (delivery pass, Stripe Billing)

The banner in the customer app sells a ¥980 monthly delivery pass. The server creates a Customer and a Subscription, and the first invoice is paid in the app with the Payment Element.

- Members pay ¥0 delivery on orders of ¥1,500 or more (the ¥2,300 order becomes ¥2,000).
- The courier still earns ¥300. FoodNow funds it from its commission, so the split is restaurant ¥1,500, courier ¥300, FoodNow ¥200.
- Membership status follows webhooks (`customer.subscription.*`, `invoice.paid`).

## Serve over HTTPS (ngrok)

Use this to show Apple Pay and Google Pay, or to open the demo on a phone. The app still runs on this computer, so the URL stops working when the computer sleeps.

1. Create an ngrok account and claim one free static domain under Domains in the ngrok dashboard.
2. Register your auth token (once).

   ```powershell
   ngrok config add-authtoken <token>
   ```

3. With the demo running, start ngrok in another terminal.

   ```powershell
   ngrok http --domain=<your-domain>.ngrok-free.dev 4242
   ```

   Newer ngrok versions use `ngrok http 4242 --url https://<your-domain>.ngrok-free.dev`. If you get `unknown flag --url`, use `--domain` as above or run `ngrok update`.

4. Set `PUBLIC_URL` in `.env` to `https://<your-domain>.ngrok-free.dev` and restart `npm run demo`. It is used for the return URL from partner sign-up.
5. In the Stripe Dashboard (test environment), add the domain under **Settings → Payment method domains**.

To check:

- Google Pay: open `/app` in Chrome with a card saved to your Google account.
- Apple Pay: open `/app` in Safari on an iPhone or Mac with a card in Wallet.

Anyone with the URL can use the demo. Stop ngrok (Ctrl+C) when you are not using it.

## Webhooks

`/webhook` ([server/index.js](server/index.js)) verifies the signature, then updates orders and FoodNow+ status. Every event received is listed in Ops.

| Event                                                                   | What the app does                  |
| ----------------------------------------------------------------------- | ---------------------------------- |
| `checkout.session.completed` / `async_payment_succeeded`                | Marks the order as paid            |
| `charge.refunded`                                                       | Marks the order as refunded        |
| `customer.subscription.created` / `updated` / `deleted`, `invoice.paid` | Updates FoodNow+ membership status |

In case a webhook doesn't arrive, the app also reads the payment status from the API when a screen opens.

To use a Dashboard webhook endpoint instead of the Stripe CLI (while serving over ngrok):

1. In the Dashboard under Developers → Webhooks, add `https://<your-domain>.ngrok-free.dev/webhook` and select the events in the table above plus `payment_intent.succeeded` and `transfer.created`. To receive `account.updated` for the restaurant and the courier, also add an endpoint for connected accounts.
2. Put the signing secret it shows (`whsec_…`) in `STRIPE_WEBHOOK_SECRET` in `.env`.
3. Start with `npm start`, not `npm run demo`. `npm run demo` overwrites the secret with the Stripe CLI's.

## Formatting and linting

| Command                | What it does                                          |
| ---------------------- | ----------------------------------------------------- |
| `npm run format`       | Formats every file with Prettier                      |
| `npm run format:check` | Reports unformatted files without changing them       |
| `npm run lint`         | Checks the JavaScript with ESLint                     |
| `npm run lint:fix`     | Fixes what ESLint can fix by itself                   |
| `npm run precommit`    | Runs `format`, then `lint`. Run it before each commit |

A git pre-commit hook (husky + lint-staged) does the same automatically on every `git commit`: it formats the staged files, lints the staged JavaScript, and stops the commit if ESLint finds an error. `npm install` sets the hook up.

## Files

| Path                               | What it holds                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------- |
| [server/index.js](server/index.js) | API, webhooks, Connect, FoodNow+                                                |
| [server/menu.js](server/menu.js)   | Menu, prices, and the split calculation                                         |
| [server/store.js](server/store.js) | Orders and account IDs (`data/store.json`, standing in for a database)          |
| [scripts/demo.js](scripts/demo.js) | Starts the server and webhook forwarding together                               |
| `public/`                          | The four screens (`app`, `ops`, `partner`, stage) and the shared `js/common.js` |

`.env` and `data/` are excluded from git.

# Commands for Demo

1. Run `npm run demo`

2. Run `ngrok http --domain=symphonic-preheated-trusting.ngrok-free.dev 4242` in another terminal

3. Go to https://symphonic-preheated-trusting.ngrok-free.dev

4. Use `4000 0000 0000 0002` for declined payment attempts and `4242 4242 4242 4242` for successful payments

Versions deployed on Render are also available at https://demo-foodnow.onrender.com and https://demo-foodnow-onboarding.onrender.com.
