// FoodNow × Stripe demo server.
// Money flow: "separate charges and transfers" on Stripe Connect.
//   1. The consumer pays FoodNow the full ¥2,300 (one PaymentIntent).
//   2. When the order is delivered, FoodNow sends two transfers:
//      restaurant ¥1,500 and courier ¥300. ¥500 stays with FoodNow.
//   Transfers happen only after delivery, so a cancellation before then is just a refund.
import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import Stripe from 'stripe';
import { MENU, RESTAURANT, DEFAULT_CART, DELIVERY_FEE, PLUS, priceCart } from './menu.js';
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

// Connected accounts can be pinned from .env, otherwise they are created in the app.
for (const role of ['restaurant', 'courier']) {
  const fromEnv = process.env[`${role.toUpperCase()}_ACCOUNT_ID`];
  if (fromEnv) store.setAccount(role, fromEnv);
}

const ROLES = {
  restaurant: {
    label: 'レストラン',
    labelEn: 'restaurant',
    business_type: 'company',
    business_profile: {
      mcc: '5812', // eating places & restaurants
      name: RESTAURANT.nameEn,
      product_description: 'Restaurant selling meals through the FoodNow marketplace',
    },
  },
  courier: {
    label: '配達員',
    labelEn: 'courier',
    business_type: 'individual',
    business_profile: {
      mcc: '4215', // courier services
      product_description: 'Independent delivery courier for FoodNow',
    },
  },
};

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
      case 'payment_intent.succeeded':
        markPaid(obj.metadata?.order_id, obj, 'webhook');
        break;
      case 'payment_intent.payment_failed': {
        const o = store.getOrder(obj.metadata?.order_id);
        if (o && o.status === 'awaiting_payment') {
          store.updateOrder(o.id, { lastPaymentError: obj.last_payment_error?.message });
        }
        break;
      }
      case 'charge.refunded': {
        const o = store.getOrder(obj.metadata?.order_id || '');
        if (o) store.updateOrder(o.id, { status: 'refunded' });
        break;
      }
      // FoodNow+ membership follows the subscription's status.
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        if (obj.id === store.getPlus().subscriptionId)
          store.setPlus({ status: obj.status, via: 'webhook' });
        break;
      case 'invoice.paid':
        await refreshPlus('webhook');
        break;
      default:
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
function markPaid(orderId, pi, via) {
  const o = orderId && store.getOrder(orderId);
  if (!o || o.status !== 'awaiting_payment') return o;
  return store.updateOrder(o.id, {
    status: 'paid',
    paidAt: Date.now(),
    paidVia: via,
    chargeId: typeof pi.latest_charge === 'string' ? pi.latest_charge : pi.latest_charge?.id,
    paymentMethodType:
      pi.payment_method_types?.length === 1 ? pi.payment_method_types[0] : undefined,
  });
}

const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((err) => {
    console.error(err);
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code });
  });

const dash = (p) => `https://dashboard.stripe.com/test/${p}`;

async function enrichOrder(o) {
  if (!o) return o;
  // Fallback when no webhook is forwarded: read the PaymentIntent directly.
  if (o.status === 'awaiting_payment' && o.paymentIntentId) {
    const pi = await stripe.paymentIntents.retrieve(o.paymentIntentId);
    if (pi.status === 'succeeded') o = markPaid(o.id, pi, 'api');
    // A redirect method (PayPay) that was declined or timed out comes back here.
    else if (pi.status === 'requires_payment_method' && pi.last_payment_error) {
      o = {
        ...o,
        paymentFailed: true,
        paymentMethodTried: pi.last_payment_error.payment_method?.type || null,
      };
    }
  }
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
    accounts: {
      restaurant: store.getAccount('restaurant') || null,
      courier: store.getAccount('courier') || null,
    },
  });
});

app.get('/api/menu', (req, res) => {
  res.json({
    restaurant: RESTAURANT,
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
async function refreshPlus(via = 'api') {
  const { subscriptionId } = store.getPlus();
  if (!subscriptionId) return store.getPlus();
  const sub = await stripe.subscriptions.retrieve(subscriptionId);
  const patch = { status: sub.status, renewsAt: sub.items.data[0]?.current_period_end || null };
  if (sub.status !== store.getPlus().status) patch.via = via;
  return store.setPlus(patch);
}

const plusView = () => {
  const p = store.getPlus();
  return {
    active: plusActive(),
    status: p.status || 'none',
    via: p.via || null,
    renewsAt: p.renewsAt || null,
    price: PLUS.price,
    minSubtotal: PLUS.minSubtotal,
    deliveryFee: DELIVERY_FEE,
    links: {
      subscription: p.subscriptionId ? dash(`subscriptions/${p.subscriptionId}`) : null,
      customer: p.customerId ? dash(`customers/${p.customerId}`) : null,
    },
  };
};

app.get(
  '/api/plus',
  wrap(async (req, res) => {
    // Fallback when no webhook is forwarded: read the subscription directly.
    if (store.getPlus().subscriptionId && !plusActive()) await refreshPlus();
    res.json(plusView());
  }),
);

app.post(
  '/api/plus/subscribe',
  wrap(async (req, res) => {
    await refreshPlus();
    if (plusActive())
      return res
        .status(409)
        .json({ error: 'すでに FoodNow+ の会員です', errorEn: 'Already a FoodNow+ member' });

    // Reopening the screen reuses the unpaid subscription instead of making another.
    const pending = store.getPlus();
    if (pending.subscriptionId && pending.status === 'incomplete') {
      const sub = await stripe.subscriptions.retrieve(pending.subscriptionId, {
        expand: ['latest_invoice.confirmation_secret'],
      });
      const secret = sub.latest_invoice?.confirmation_secret?.client_secret;
      if (secret) return res.json({ clientSecret: secret, subscriptionId: sub.id });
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
    store.setPlus({ subscriptionId: sub.id, status: sub.status, via: null });
    res.json({
      clientSecret: sub.latest_invoice.confirmation_secret.client_secret,
      subscriptionId: sub.id,
    });
  }),
);

// Ends the membership now, so the demo can be run again.
app.post(
  '/api/plus/cancel',
  wrap(async (req, res) => {
    const { subscriptionId } = store.getPlus();
    if (subscriptionId) {
      await stripe.subscriptions.cancel(subscriptionId).catch(() => {});
      store.setPlus({ status: 'canceled', via: 'api' });
    }
    res.json(plusView());
  }),
);

// ---------- Orders ----------
app.post(
  '/api/orders',
  wrap(async (req, res) => {
    const quote = priceCart(req.body?.cart, { plus: plusActive() });
    if (quote.lines.length === 0)
      return res.status(400).json({ error: 'カートが空です', errorEn: 'Your cart is empty' });

    const id = `FN-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const pi = await stripe.paymentIntents.create(
      {
        amount: quote.total,
        currency: 'jpy',
        // Which methods show (cards, wallets, Link, PayPay…) is set per market in
        // the Dashboard: Settings → Payment methods.
        automatic_payment_methods: { enabled: true },
        transfer_group: id, // ties the charge to the transfers made at delivery
        description: `FoodNow order ${id} · ${RESTAURANT.nameEn}`,
        metadata: { order_id: id, restaurant: RESTAURANT.nameEn, foodnow_plus: String(quote.plus) },
      },
      { idempotencyKey: `pi-${id}` },
    );

    store.putOrder({
      id,
      createdAt: Date.now(),
      status: 'awaiting_payment',
      ...quote,
      paymentIntentId: pi.id,
      transfers: [],
    });
    res.json({ orderId: id, clientSecret: pi.client_secret, quote });
  }),
);

app.get(
  '/api/orders',
  wrap(async (req, res) =>
    res.json(await Promise.all(store.listOrders().slice(0, 20).map(enrichOrder))),
  ),
);

app.get(
  '/api/orders/:id',
  wrap(async (req, res) => {
    const o = await enrichOrder(store.getOrder(req.params.id));
    if (!o) return res.status(404).json({ error: 'not found' });
    res.json(o);
  }),
);

// Payment details for the ops console: method, Radar outcome, Stripe fee.
app.get(
  '/api/orders/:id/payment',
  wrap(async (req, res) => {
    const o = store.getOrder(req.params.id);
    if (!o) return res.status(404).json({ error: 'not found' });
    const pi = await stripe.paymentIntents.retrieve(o.paymentIntentId, {
      expand: ['latest_charge.balance_transaction'],
    });
    const ch = pi.latest_charge;
    const bt = ch?.balance_transaction;
    res.json({
      status: pi.status,
      amount: pi.amount,
      method: ch?.payment_method_details?.type,
      wallet: ch?.payment_method_details?.card?.wallet?.type,
      brand: ch?.payment_method_details?.card?.brand,
      last4: ch?.payment_method_details?.card?.last4,
      radar: ch?.outcome && {
        riskLevel: ch.outcome.risk_level,
        riskScore: ch.outcome.risk_score,
        sellerMessage: ch.outcome.seller_message,
      },
      stripeFee: bt?.fee ?? null,
      net: bt?.net ?? null,
    });
  }),
);

app.post(
  '/api/orders/:id/pickup',
  wrap(async (req, res) => {
    const o = store.getOrder(req.params.id);
    if (!o) return res.status(404).json({ error: 'not found' });
    if (o.status !== 'paid') return res.status(409).json({ error: `status is ${o.status}` });
    res.json(store.updateOrder(o.id, { status: 'picked_up', pickedUpAt: Date.now() }));
  }),
);

// Delivered → two transfers. This is the "one button" in the demo.
app.post(
  '/api/orders/:id/deliver',
  wrap(async (req, res) => {
    let o = await enrichOrder(store.getOrder(req.params.id));
    if (!o) return res.status(404).json({ error: 'not found' });
    if (!['paid', 'picked_up', 'delivered'].includes(o.status)) {
      return res.status(409).json({
        error: `支払いが完了していません(${o.status})`,
        errorEn: `Payment is not complete (${o.status})`,
      });
    }
    const missing = ['restaurant', 'courier'].filter((r) => !store.getAccount(r));
    if (missing.length) {
      return res.status(409).json({
        error: `接続アカウントが未登録です: ${missing.map((r) => ROLES[r].label).join('、')}`,
        errorEn: `No connected account yet for: ${missing.map((r) => ROLES[r].labelEn).join(', ')}`,
      });
    }

    const done = new Set((o.transfers || []).map((t) => t.role));
    const transfers = [...(o.transfers || [])];
    for (const role of ['restaurant', 'courier']) {
      if (done.has(role)) continue;
      const t = await stripe.transfers.create(
        {
          amount: o.split[role],
          currency: 'jpy',
          destination: store.getAccount(role),
          transfer_group: o.id,
          // Funds the transfer from this charge, so it works while the charge is still pending.
          source_transaction: o.chargeId,
          description: `${o.id} · ${ROLES[role].label}`,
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
  }),
);

// Cancel before delivery = refund only; nothing was transferred yet.
app.post(
  '/api/orders/:id/cancel',
  wrap(async (req, res) => {
    const o = store.getOrder(req.params.id);
    if (!o) return res.status(404).json({ error: 'not found' });
    if (o.status === 'awaiting_payment') {
      await stripe.paymentIntents.cancel(o.paymentIntentId).catch(() => {});
      return res.json(store.updateOrder(o.id, { status: 'canceled' }));
    }
    if (!['paid', 'picked_up'].includes(o.status)) {
      return res.status(409).json({
        error: '配達完了後のキャンセルは、返金と送金の取り消しが必要です(このデモでは対象外)',
        errorEn:
          'After delivery, a cancellation needs a refund and transfer reversals (not covered in this demo)',
      });
    }
    const r = await stripe.refunds.create(
      { payment_intent: o.paymentIntentId, metadata: { order_id: o.id } },
      { idempotencyKey: `re-${o.id}` },
    );
    res.json(store.updateOrder(o.id, { status: 'refunded', refundId: r.id }));
  }),
);

app.get('/api/events', (req, res) => res.json(store.events()));
app.post('/api/reset', (req, res) => {
  store.reset();
  res.json({ ok: true });
});

// ---------- Connect: restaurant & courier ----------
function roleParam(req, res) {
  const role = req.params.role;
  if (!ROLES[role]) {
    res.status(404).json({ error: 'unknown role' });
    return null;
  }
  return role;
}

app.post(
  '/api/connect/:role/onboard',
  wrap(async (req, res) => {
    const role = roleParam(req, res);
    if (!role) return;
    let accountId = store.getAccount(role);
    if (!accountId) {
      const cfg = ROLES[role];
      // Accounts v2. New platforms use Stripe-managed risk: Stripe collects KYC,
      // owns negative-balance losses and collects its fees from the account, and
      // the account gets the Express dashboard. "recipient" lets it receive
      // transfers into a Stripe balance; Stripe-owned losses also require "merchant".
      const acct = await stripe.v2.core.accounts.create({
        display_name: cfg.business_profile.name || `FoodNow ${cfg.label}`,
        contact_email: `${role}@example.com`,
        dashboard: 'express',
        identity: { country: 'jp', entity_type: cfg.business_type },
        configuration: {
          merchant: {
            mcc: cfg.business_profile.mcc,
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
    res.json({ url: link.url, accountId });
  }),
);

app.post(
  '/api/connect/:role/dashboard',
  wrap(async (req, res) => {
    const role = roleParam(req, res);
    if (!role) return;
    const id = store.getAccount(role);
    if (!id) return res.status(409).json({ error: '未登録です', errorEn: 'Not registered yet' });
    const link = await stripe.accounts.createLoginLink(id);
    res.json({ url: link.url });
  }),
);

app.post('/api/connect/:role/forget', (req, res) => {
  const role = roleParam(req, res);
  if (!role) return;
  store.setAccount(role, undefined);
  res.json({ ok: true });
});

app.get(
  '/api/connect/:role',
  wrap(async (req, res) => {
    const role = roleParam(req, res);
    if (!role) return;
    const id = store.getAccount(role);
    if (!id) return res.json({ role, connected: false });

    const opts = { stripeAccount: id };
    const [acct, v2, balance, payouts, transfers, txns] = await Promise.all([
      stripe.accounts.retrieve(id),
      stripe.v2.core.accounts
        .retrieve(id, { include: ['configuration.recipient', 'requirements'] })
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
      role,
      connected: true,
      accountId: id,
      dashboardUrl: dash(`connect/accounts/${id}`),
      detailsSubmitted: acct.details_submitted,
      chargesEnabled: acct.charges_enabled,
      payoutsEnabled: acct.payouts_enabled,
      transfersCapability:
        v2?.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status ||
        acct.capabilities?.transfers ||
        'inactive',
      currentlyDue: acct.requirements?.currently_due || [],
      displayName:
        acct.business_profile?.name || acct.individual?.last_name_kanji || acct.email || null,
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
      payouts: payouts.data.map((p) => ({
        id: p.id,
        amount: p.amount,
        arrivalDate: p.arrival_date,
        status: p.status,
      })),
      transfers: transfers.data.map((t) => ({
        id: t.id,
        amount: t.amount,
        created: t.created,
        orderId: t.metadata?.order_id || t.transfer_group,
      })),
    });
  }),
);

app.listen(PORT, () => {
  console.log(`FoodNow demo → ${PUBLIC_URL}`);
  console.log(`  Stage (all screens): ${PUBLIC_URL}/`);
  console.log(
    `  Webhook: ${STRIPE_WEBHOOK_SECRET ? 'signature check on /webhook' : 'not set — orders confirm via API read'}`,
  );
});
