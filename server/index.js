// FoodNow × Stripe demo server.
// Money flow: "separate charges and transfers" on Stripe Connect.
//   1. The consumer pays FoodNow the full ¥2,300 (one Checkout Session, shown
//      in the app with the Payment Element).
//   2. When the order is delivered, FoodNow sends two transfers:
//      restaurant ¥1,500 and courier ¥300. ¥500 stays with FoodNow.
//   Transfers happen only after delivery, so a cancellation before then is just a refund.
import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import Stripe from 'stripe';
import {
  MENU,
  RESTAURANT,
  CUSTOMER,
  DEFAULT_CART,
  DELIVERY_FEE,
  COMMISSION_RATE,
  PLUS,
  priceCart,
} from './menu.js';
import { store } from './store.js';

const {
  STRIPE_SECRET_KEY,
  STRIPE_PUBLISHABLE_KEY,
  STRIPE_WEBHOOK_SECRET,
  PORT = 4242,
} = process.env;
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');

if (!STRIPE_SECRET_KEY || !STRIPE_PUBLISHABLE_KEY) {
  console.error('Set STRIPE_SECRET_KEY and STRIPE_PUBLISHABLE_KEY in .env (copy .env.example).');
  process.exit(1);
}
if (!/^(sk|rk)_test_/.test(STRIPE_SECRET_KEY) || !STRIPE_PUBLISHABLE_KEY.startsWith('pk_test_')) {
  console.error('This demo only runs with test-mode keys (sk_test_ / pk_test_).');
  process.exit(1);
}

const stripe = new Stripe(STRIPE_SECRET_KEY, {
  appInfo: { name: 'foodnow-demo', version: '1.0.0' },
});

// The two kinds of connected account.
const ROLES = {
  restaurant: { entityType: 'company', mcc: '5812', displayName: RESTAURANT.name }, // eating places
  courier: { entityType: 'individual', mcc: '4215', displayName: 'FoodNow courier' }, // courier services
};
const ROLE_NAMES = Object.keys(ROLES);

// Connected accounts can be pinned from .env, otherwise they are created in the app.
for (const role of ROLE_NAMES) {
  const fromEnv = process.env[`${role.toUpperCase()}_ACCOUNT_ID`];
  if (fromEnv) store.setAccount(role, fromEnv);
}

const app = express();

// ---------- Webhook (raw body, before express.json) ----------
app.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!STRIPE_WEBHOOK_SECRET) return res.status(400).send('STRIPE_WEBHOOK_SECRET not set');
  let event;
  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      req.headers['stripe-signature'],
      STRIPE_WEBHOOK_SECRET,
    );
  } catch (err) {
    console.warn('Webhook signature check failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  const obj = event.data.object;
  const orderId = obj.metadata?.order_id || obj.transfer_group;
  store.logEvent({
    type: event.type,
    id: event.id,
    object: obj.id,
    orderId,
    account: event.account,
  });

  try {
    switch (event.type) {
      // Cards and PayPay complete with payment_status "paid". Methods that
      // settle later send async_payment_succeeded instead.
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        await syncPayment(store.getOrder(orderId || ''), 'webhook');
        break;
      case 'charge.refunded': {
        const o = store.getOrder(obj.metadata?.order_id || '');
        if (o) store.updateOrder(o.id, { status: 'refunded' });
        break;
      }
      // FoodNow+ membership follows the subscription's status.
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        if (obj.id === store.getPlus().subscriptionId) store.setPlus({ status: obj.status });
        break;
      case 'invoice.paid':
        await refreshPlus();
        break;
    }
  } catch (err) {
    console.error('Webhook handler error', err);
  }
  res.json({ received: true });
});

app.use(express.json());
app.use(express.static(path.resolve('public'), { extensions: ['html'] }));

// ---------- Helpers ----------
/** The Checkout Session that collects an order's payment. */
function createSession(order, origin) {
  const line = (name, unit_amount, quantity = 1) => ({
    quantity,
    price_data: { currency: 'jpy', unit_amount, product_data: { name } },
  });
  return stripe.checkout.sessions.create({
    ui_mode: 'elements', // our own page, with the Payment Element
    mode: 'payment',
    // Which methods show (cards, wallets, Link, PayPay…) is set per market in
    // the Dashboard: Settings → Payment methods.
    line_items: [
      ...order.lines.map((l) => line(l.name, l.unit, l.qty)),
      ...(order.deliveryFee ? [line('Delivery fee', order.deliveryFee)] : []),
    ],
    locale: 'en',
    customer_email: CUSTOMER.email,
    // Redirect methods (PayPay) come back here.
    return_url: `${origin || PUBLIC_URL}/app?order=${order.id}`,
    payment_intent_data: {
      transfer_group: order.id, // ties the charge to the transfers made at delivery
      description: `FoodNow order ${order.id} · ${RESTAURANT.name}`,
      metadata: {
        order_id: order.id,
        restaurant: RESTAURANT.name,
        foodnow_plus: String(order.plus),
      },
    },
    metadata: { order_id: order.id },
  });
}

/**
 * Read the order's Checkout Session and mark the order paid once it is, or
 * canceled once the session has expired unpaid (so it is not read again).
 * Called from the webhook, and from the API when no webhook is forwarded.
 */
async function syncPayment(o, via) {
  if (!o || o.status !== 'awaiting_payment' || !o.checkoutSessionId) return o;
  const session = await stripe.checkout.sessions.retrieve(o.checkoutSessionId, {
    expand: ['payment_intent'],
  });
  const pi = session.payment_intent;
  if (session.payment_status === 'paid') {
    return store.updateOrder(o.id, {
      status: 'paid',
      paidAt: Date.now(),
      paidVia: via,
      paymentIntentId: pi.id, // for the refund
      chargeId: pi.latest_charge, // funds the transfers
    });
  }
  if (session.status === 'expired') return store.updateOrder(o.id, { status: 'canceled' });
  // A redirect method (PayPay) that was declined or timed out comes back here.
  if (pi?.last_payment_error) return { ...o, paymentFailed: true };
  return o;
}

/** Close an order that was never paid. A paid order is left as it is. */
async function cancelUnpaid(order) {
  const o = await syncPayment(order, 'api'); // it may have been paid a moment ago
  if (o.status !== 'awaiting_payment') return o;
  await stripe.checkout.sessions.expire(o.checkoutSessionId).catch(() => {});
  return store.updateOrder(o.id, { status: 'canceled' });
}

// Routes with :id or :role get the order or the role checked here, once.
app.param('id', (req, res, next, id) => {
  req.order = store.getOrder(id);
  if (!req.order) return res.status(404).json({ error: 'not found' });
  next();
});
app.param('role', (req, res, next, role) => {
  if (!ROLES[role]) return res.status(404).json({ error: 'unknown role' });
  next();
});

const dash = (p) => `https://dashboard.stripe.com/test/${p}`;

async function enrichOrder(o) {
  o = await syncPayment(o, 'api');
  const links = {
    payment: o.paymentIntentId && dash(`payments/${o.paymentIntentId}`),
    transfers: (o.transfers || []).map((t) => ({ ...t, url: dash(`connect/transfers/${t.id}`) })),
  };
  return { ...o, links };
}

// ---------- Config / menu ----------
app.get('/api/config', (req, res) => {
  res.json({
    publishableKey: STRIPE_PUBLISHABLE_KEY,
    webhook: Boolean(STRIPE_WEBHOOK_SECRET),
    commissionRate: COMMISSION_RATE,
    // Connected account per role: { id, url of its Dashboard page }, or null.
    accounts: Object.fromEntries(
      ROLE_NAMES.map((role) => {
        const id = store.getAccount(role);
        return [role, id ? { id, url: dash(`connect/accounts/${id}`) } : null];
      }),
    ),
  });
});

app.get('/api/menu', (req, res) => {
  res.json({
    restaurant: RESTAURANT,
    customer: CUSTOMER,
    menu: MENU,
    defaultCart: DEFAULT_CART,
    quote: priceCart(DEFAULT_CART, { plus: plusActive() }),
  });
});

app.post('/api/quote', (req, res) => res.json(priceCart(req.body?.cart, { plus: plusActive() })));

// ---------- FoodNow+ delivery pass (Stripe Billing) ----------
// A monthly subscription. Members pay no delivery fee; the courier still earns
// ¥300 per delivery, funded by FoodNow. The demo has one consumer, so there is
// one Customer and at most one Subscription, kept in the store.
const plusActive = () => ['active', 'trialing'].includes(store.getPlus().status);

let plusPriceId;
async function plusPrice() {
  if (plusPriceId) return plusPriceId;
  const found = await stripe.prices.list({ lookup_keys: [PLUS.lookupKey], active: true, limit: 1 });
  const price =
    found.data[0] ||
    (await stripe.prices.create({
      currency: 'jpy',
      unit_amount: PLUS.price,
      recurring: { interval: 'month' },
      lookup_key: PLUS.lookupKey,
      product_data: { name: 'FoodNow+', statement_descriptor: 'FOODNOW PLUS' },
    }));
  plusPriceId = price.id;
  return plusPriceId;
}

/** Read the subscription from Stripe and store its status. */
async function refreshPlus() {
  const { subscriptionId } = store.getPlus();
  if (!subscriptionId) return;
  const sub = await stripe.subscriptions.retrieve(subscriptionId);
  store.setPlus({ status: sub.status, renewsAt: sub.items.data[0]?.current_period_end || null });
}

const plusView = () => {
  const p = store.getPlus();
  return {
    active: plusActive(),
    status: p.status || 'none',
    renewsAt: p.renewsAt || null,
    price: PLUS.price,
    minSubtotal: PLUS.minSubtotal,
    deliveryFee: DELIVERY_FEE,
    subscriptionUrl: p.subscriptionId ? dash(`subscriptions/${p.subscriptionId}`) : null,
  };
};

app.get('/api/plus', async (req, res) => {
  // Fallback when no webhook is forwarded: read the subscription directly.
  if (store.getPlus().subscriptionId && !plusActive()) await refreshPlus();
  res.json(plusView());
});

app.post('/api/plus/subscribe', async (req, res) => {
  await refreshPlus();
  if (plusActive()) return res.status(409).json({ error: 'Already a FoodNow+ member' });

  // Reopening the screen reuses the unpaid subscription instead of making another.
  const pending = store.getPlus();
  if (pending.subscriptionId && pending.status === 'incomplete') {
    const sub = await stripe.subscriptions.retrieve(pending.subscriptionId, {
      expand: ['latest_invoice.confirmation_secret'],
    });
    const secret = sub.latest_invoice?.confirmation_secret?.client_secret;
    if (secret) return res.json({ clientSecret: secret });
  }

  let { customerId } = store.getPlus();
  if (!customerId) {
    const customer = await stripe.customers.create({
      name: 'FoodNow demo customer',
      metadata: { platform: 'foodnow-demo' },
    });
    customerId = customer.id;
    store.setPlus({ customerId });
  }
  // The first invoice is paid in the app with the Payment Element; the card is
  // saved on the subscription for the monthly renewals.
  const sub = await stripe.subscriptions.create({
    customer: customerId,
    items: [{ price: await plusPrice() }],
    payment_behavior: 'default_incomplete',
    payment_settings: { save_default_payment_method: 'on_subscription' },
    expand: ['latest_invoice.confirmation_secret'],
    metadata: { product: 'foodnow_plus' },
  });
  store.setPlus({ subscriptionId: sub.id, status: sub.status });
  res.json({ clientSecret: sub.latest_invoice.confirmation_secret.client_secret });
});

// Ends the membership now, so the demo can be run again.
app.post('/api/plus/cancel', async (req, res) => {
  const { subscriptionId } = store.getPlus();
  if (subscriptionId) {
    await stripe.subscriptions.cancel(subscriptionId).catch(() => {});
    store.setPlus({ status: 'canceled' });
  }
  res.json(plusView());
});

// ---------- Orders ----------
app.post('/api/orders', async (req, res) => {
  const quote = priceCart(req.body?.cart, { plus: plusActive() });
  if (quote.lines.length === 0) return res.status(400).json({ error: 'Your cart is empty' });

  const id = `FN-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const order = { id, createdAt: Date.now(), status: 'awaiting_payment', ...quote, transfers: [] };
  // The page's origin, so the return URL also works over a tunnel.
  const session = await createSession(order, req.get('origin'));
  store.putOrder({ ...order, checkoutSessionId: session.id });
  res.json({ orderId: id, clientSecret: session.client_secret, quote });
});

app.get('/api/orders', async (req, res) =>
  res.json(await Promise.all(store.listOrders().slice(0, 20).map(enrichOrder))),
);

app.get('/api/orders/:id', async (req, res) => {
  res.json(await enrichOrder(req.order));
});

// Payment details for the ops console: method, Radar outcome, Stripe fee, how
// the card network judged it, and every attempt (a declined card, then the one
// that went through).
app.get('/api/orders/:id/payment', async (req, res) => {
  const o = req.order;
  const [pi, attempts] = await Promise.all([
    stripe.paymentIntents.retrieve(o.paymentIntentId, {
      expand: ['latest_charge.balance_transaction'],
    }),
    stripe.charges.list({ payment_intent: o.paymentIntentId, limit: 10 }),
  ]);
  const ch = pi.latest_charge;
  const bt = ch?.balance_transaction;
  const card = ch?.payment_method_details?.card; // none for PayPay and Link
  res.json({
    method: ch?.payment_method_details?.type,
    wallet: card?.wallet?.type,
    brand: card?.brand,
    last4: card?.last4,
    radar: ch?.outcome && {
      riskLevel: ch.outcome.risk_level,
      riskScore: ch.outcome.risk_score,
    },
    stripeFee: bt?.fee ?? null,
    // "approved_by_network", "declined_by_network", "not_sent_to_network" …
    networkStatus: ch?.outcome?.network_status ?? null,
    network: card?.network ?? null,
    networkToken: card?.network_token?.used ?? null, // true: charged with the network's token
    cvc: card?.checks?.cvc_check ?? null,
    threeDS: card?.three_d_secure?.result ?? null,
    // Oldest first: each try on this order, with the decline reason for the failed ones.
    attempts: attempts.data
      .map((c) => ({
        status: c.status,
        method: c.payment_method_details?.type,
        last4: c.payment_method_details?.card?.last4,
        reason: c.outcome?.reason || c.failure_code || null,
      }))
      .reverse(),
  });
});

app.post('/api/orders/:id/pickup', async (req, res) => {
  const o = req.order;
  if (o.status !== 'paid') return res.status(409).json({ error: `status is ${o.status}` });
  res.json(store.updateOrder(o.id, { status: 'picked_up', pickedUpAt: Date.now() }));
});

// Delivered → two transfers. This is the "one button" in the demo.
app.post('/api/orders/:id/deliver', async (req, res) => {
  let o = await enrichOrder(req.order);
  if (!['paid', 'picked_up', 'delivered'].includes(o.status)) {
    return res.status(409).json({
      error: `Payment is not complete (${o.status})`,
    });
  }
  const missing = ROLE_NAMES.filter((r) => !store.getAccount(r));
  if (missing.length) {
    return res.status(409).json({
      error: `No connected account yet for: ${missing.join(', ')}`,
    });
  }

  const done = new Set((o.transfers || []).map((t) => t.role));
  const transfers = [...(o.transfers || [])];
  for (const role of ROLE_NAMES) {
    if (done.has(role)) continue;
    const t = await stripe.transfers.create(
      {
        amount: o.split[role],
        currency: 'jpy',
        destination: store.getAccount(role),
        transfer_group: o.id,
        // Funds the transfer from this charge, so it works while the charge is still pending.
        source_transaction: o.chargeId,
        description: `${o.id} · ${role}`,
        metadata: { order_id: o.id, role },
      },
      { idempotencyKey: `tr-${o.id}-${role}` },
    );
    transfers.push({ role, id: t.id, amount: t.amount, destination: t.destination });
    store.updateOrder(o.id, { transfers });
  }
  o = store.updateOrder(o.id, {
    status: 'delivered',
    deliveredAt: o.deliveredAt || Date.now(),
    transfers,
  });
  res.json(await enrichOrder(o));
});

// The customer left checkout without paying. This never refunds.
app.post('/api/orders/:id/abandon', async (req, res) => {
  res.json(await cancelUnpaid(req.order));
});

// Cancel before delivery = refund only; nothing was transferred yet.
app.post('/api/orders/:id/cancel', async (req, res) => {
  const o = await cancelUnpaid(req.order);
  if (o.status === 'canceled') return res.json(o);
  if (!['paid', 'picked_up'].includes(o.status)) {
    return res.status(409).json({
      error:
        'After delivery, a cancellation needs a refund and transfer reversals (not covered in this demo)',
    });
  }
  const r = await stripe.refunds.create(
    { payment_intent: o.paymentIntentId, metadata: { order_id: o.id } },
    { idempotencyKey: `re-${o.id}` },
  );
  res.json(store.updateOrder(o.id, { status: 'refunded', refundId: r.id }));
});

app.get('/api/events', (req, res) => res.json(store.events()));
app.post('/api/reset', (req, res) => {
  store.reset();
  res.json({ ok: true });
});

// ---------- Connect: restaurant & courier ----------
app.post('/api/connect/:role/onboard', async (req, res) => {
  const { role } = req.params;
  let accountId = store.getAccount(role);
  if (!accountId) {
    const cfg = ROLES[role];
    // Accounts v2. New platforms use Stripe-managed risk: Stripe collects KYC,
    // owns negative-balance losses and collects its fees from the account, and
    // the account gets the Express dashboard. "recipient" lets it receive
    // transfers into a Stripe balance; Stripe-owned losses also require "merchant".
    const acct = await stripe.v2.core.accounts.create({
      display_name: cfg.displayName,
      contact_email: `${role}@example.com`,
      dashboard: 'express',
      identity: { country: 'jp', entity_type: cfg.entityType },
      configuration: {
        merchant: {
          mcc: cfg.mcc,
          capabilities: { card_payments: { requested: true } },
        },
        recipient: {
          capabilities: { stripe_balance: { stripe_transfers: { requested: true } } },
        },
      },
      defaults: { responsibilities: { fees_collector: 'stripe', losses_collector: 'stripe' } },
      metadata: { role, platform: 'foodnow-demo' },
    });
    accountId = acct.id;
    store.setAccount(role, accountId);
  }
  const link = await stripe.v2.core.accountLinks.create({
    account: accountId,
    use_case: {
      type: 'account_onboarding',
      account_onboarding: {
        refresh_url: `${PUBLIC_URL}/partner?role=${role}&onboarding=refresh`,
        return_url: `${PUBLIC_URL}/partner?role=${role}&onboarding=done`,
      },
    },
  });
  res.json({ url: link.url });
});

app.post('/api/connect/:role/dashboard', async (req, res) => {
  const { role } = req.params;
  const id = store.getAccount(role);
  if (!id) return res.status(409).json({ error: 'Not registered yet' });
  const link = await stripe.accounts.createLoginLink(id);
  res.json({ url: link.url });
});

app.get('/api/connect/:role', async (req, res) => {
  const id = store.getAccount(req.params.role);
  if (!id) return res.json({ connected: false });

  const opts = { stripeAccount: id };
  const [acct, v2, balance, payouts, transfers, txns] = await Promise.all([
    stripe.accounts.retrieve(id),
    stripe.v2.core.accounts
      .retrieve(id, { include: ['configuration.recipient'] })
      .catch(() => null), // accounts created with v1 (e.g. pinned in .env)
    stripe.balance.retrieve({}, opts),
    stripe.payouts.list({ limit: 5 }, opts),
    stripe.transfers.list({ destination: id, limit: 10 }),
    stripe.balanceTransactions.list({ limit: 50 }, opts),
  ]);

  const jpy = (arr) =>
    (arr || []).filter((b) => b.currency === 'jpy').reduce((s, b) => s + b.amount, 0);
  const now = Math.floor(Date.now() / 1000);
  const pendingDates = txns.data
    .filter((t) => t.status === 'pending' && t.available_on > now)
    .map((t) => t.available_on);
  const upcomingPayout = payouts.data
    .filter((p) => ['pending', 'in_transit'].includes(p.status))
    .sort((a, b) => a.arrival_date - b.arrival_date)[0];

  res.json({
    connected: true,
    accountId: id,
    detailsSubmitted: acct.details_submitted,
    payoutsEnabled: acct.payouts_enabled,
    transfersCapability:
      v2?.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status ||
      acct.capabilities?.transfers ||
      'inactive',
    schedule: acct.settings?.payouts?.schedule || null,
    balance: { available: jpy(balance.available), pending: jpy(balance.pending) },
    nextAvailableOn: pendingDates.length ? Math.min(...pendingDates) : null,
    upcomingPayout: upcomingPayout
      ? {
          amount: upcomingPayout.amount,
          arrivalDate: upcomingPayout.arrival_date,
          status: upcomingPayout.status,
        }
      : null,
    transfers: transfers.data.map((t) => ({
      id: t.id,
      amount: t.amount,
      created: t.created,
      orderId: t.metadata?.order_id || t.transfer_group,
    })),
  });
});

// Express 5 passes errors from async handlers here (a failed Stripe call, for example).
app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.statusCode || 500).json({ error: err.message, code: err.code });
});

app.listen(PORT, () => {
  console.log(`FoodNow demo → ${PUBLIC_URL}`);
  console.log(`  Stage (all screens): ${PUBLIC_URL}/`);
  console.log(
    `  Webhook: ${STRIPE_WEBHOOK_SECRET ? 'signature check on /webhook' : 'not set — orders confirm via API read'}`,
  );
});
