import {
  api,
  post,
  yen,
  toast,
  esc,
  fmtDay,
  announce,
  onAnnounce,
  status,
  logo,
} from './common.js';

const root = document.getElementById('root');
const state = {
  cfg: null,
  menu: null,
  cart: {},
  quote: null,
  stripe: null,
  timer: null,
  screen: null,
  plus: null,
  trackingId: null,
  orderId: null, // the unpaid order on the checkout screen
};

const params = new URLSearchParams(location.search);

const payLabel = () => `Pay ${yen(state.quote.total)}`;
const isPlus = () => Boolean(state.plus?.active);
// Delivery fee row: members see the list price struck through, then ¥0.
const feeLabel = (q) =>
  `<span>Delivery fee${q.plus ? ' <span class="plus-tag">FoodNow+</span>' : ''}</span>`;
const feeCell = (q) =>
  q.plus
    ? `<span><s class="muted">${yen(q.listDeliveryFee)}</s> <b class="plus-free">${yen(0)}</b></span>`
    : `<span>${yen(q.deliveryFee)}</span>`;

// The app's look for Stripe's payment fields.
const ELEMENTS_STYLE = {
  fonts: [
    {
      cssSrc: 'https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;700&display=swap',
    },
  ],
  appearance: {
    theme: 'stripe',
    variables: {
      colorPrimary: '#16213a',
      colorText: '#16213a',
      colorDanger: '#c2352b',
      fontFamily: '"Noto Sans JP", system-ui, sans-serif',
      borderRadius: '12px',
      spacingUnit: '4px',
    },
    rules: {
      '.Input': { boxShadow: 'none', borderColor: '#e6e3da' },
      '.Tab': { borderColor: '#e6e3da' },
    },
  },
};

// A payment source gives mountPaymentForm() the same three things whichever
// Stripe API is behind it: express(options) and payment(options) create the
// elements, confirm(walletEvent) pays and resolves to an error or nothing.

/** An order: a Checkout Session. */
async function orderPayment(clientSecret) {
  const checkout = state.stripe.initCheckoutElementsSdk({
    clientSecret,
    elementsOptions: ELEMENTS_STYLE,
  });
  const loaded = await checkout.loadActions();
  if (loaded.type === 'error') throw new Error(loaded.error.message);
  return {
    express: (options) => checkout.createExpressCheckoutElement(options),
    payment: (options) => checkout.createPaymentElement(options),
    async confirm(walletEvent) {
      const result = await loaded.actions.confirm({
        redirect: 'if_required', // cards finish on this page; PayPay leaves and comes back
        ...(walletEvent && { expressCheckoutConfirmEvent: walletEvent }),
      });
      return result.type === 'error' ? result.error : null;
    },
  };
}

/** The FoodNow+ sign-up: the first invoice of a subscription. */
function subscriptionPayment(clientSecret, returnUrl) {
  const elements = state.stripe.elements({ clientSecret, ...ELEMENTS_STYLE });
  return {
    express: (options) => elements.create('expressCheckout', options),
    payment: (options) => elements.create('payment', options),
    async confirm() {
      const { error: invalid } = await elements.submit(); // checks the fields
      if (invalid) return invalid;
      const { error } = await state.stripe.confirmPayment({
        elements,
        clientSecret,
        confirmParams: { return_url: returnUrl },
        redirect: 'if_required',
      });
      return error;
    },
  };
}

// ---------- Payment form, shared by checkout and the FoodNow+ sign-up ----------
/** The card that holds the wallet buttons and the Payment Element. */
const paymentCard = () => `
      <div class="card" id="paycard" style="display:flex;flex-direction:column;gap:14px">
        <div id="express"></div>
        <div class="divider" id="or">Or pay another way</div>
        <div id="payment"><div class="row muted" style="justify-content:center;padding:24px"><span class="spinner"></span></div></div>
        <div class="test-hint"><span>Test mode · card 4242 4242 4242 4242</span><button id="copy">Copy</button></div>
        <div class="err" id="err"></div>
      </div>`;

function wireCopyButton() {
  root.querySelector('#copy').onclick = () => {
    navigator.clipboard?.writeText('4242424242424242');
    toast('Test card number copied');
  };
}

/** The form could not be set up (the order or the subscription was not created). */
function showFormError(msg) {
  const el = root.querySelector('#payment');
  if (el) el.innerHTML = `<p class="err">${esc(msg)}</p>`;
}

function showError(msg) {
  const el = root.querySelector('#err');
  if (el) el.textContent = msg || '';
}

/**
 * Mount the wallet buttons and the Payment Element into paymentCard(), and make
 * `button` pay. Calls onPaid() once the payment went through.
 * `source` is orderPayment() or subscriptionPayment(); walletButton is the
 * wording on the Apple Pay / Google Pay buttons.
 */
function mountPaymentForm({ source, button, label, walletButton, onPaid }) {
  // Pay while the button shows a spinner. On an error the button gets its
  // label back and the message is shown.
  const pay = async (walletEvent) => {
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span> Processing…`;
    showError('');
    const error = await source.confirm(walletEvent);
    if (!error) return onPaid();
    button.disabled = false;
    button.textContent = label();
    showError(error.message);
  };

  // Apple Pay / Google Pay buttons. Wallets shown here are left out of the
  // Payment Element below by Stripe, so each one appears once.
  const express = source.express({
    buttonHeight: 54, // same as the pay button below (Google Pay brand guidelines)
    buttonType: { applePay: walletButton, googlePay: walletButton },
    paymentMethods: {
      applePay: 'always',
      googlePay: 'always',
      link: 'never',
      paypal: 'never',
      amazonPay: 'never',
      klarna: 'never',
    },
  });
  express.on('ready', ({ availablePaymentMethods }) => {
    if (availablePaymentMethods) return;
    // No wallet on this device: hide the row and turn the divider into a heading.
    root.querySelector('#express')?.classList.add('hidden');
    const or = root.querySelector('#or');
    if (or) or.textContent = 'Payment details';
  });
  express.on('confirm', pay);
  express.mount('#express');

  // Cards and any other method enabled in the Dashboard for JPY (PayPay…).
  // Tabs keep every method visible at the top of a phone screen.
  const payment = source.payment({ layout: { type: 'tabs', defaultCollapsed: false } });
  payment.on('ready', () => (button.disabled = false));
  payment.mount('#payment');

  button.onclick = () => pay();
}

init().catch((e) => toast(e.message, 'error'));

// Membership changed in another screen (e.g. canceled from Ops): refresh the menu.
onAnnounce(async (m) => {
  // Another screen moved the order on (picked up, delivered, refunded).
  if (m.type === 'order-updated' && m.data?.id === state.trackingId) return refreshTracking();
  if (m.type !== 'plus-updated') return;
  state.plus = await api('/api/plus');
  if (state.screen === 'menu') showMenu();
});

async function init() {
  [state.cfg, state.menu, state.plus] = await Promise.all([
    api('/api/config'),
    api('/api/menu'),
    api('/api/plus'),
  ]);
  // English fields, whatever the browser's language is.
  state.stripe = Stripe(state.cfg.publishableKey, { locale: 'en' });
  state.cart = { ...state.menu.defaultCart };
  state.quote = state.menu.quote;

  const orderId = params.get('order');
  if (orderId) return showTracking(orderId);
  showMenu();
}

// ---------------- Menu ----------------
function showMenu() {
  stopPolling();
  state.screen = 'menu';
  window.scrollTo(0, 0);
  const { restaurant, menu } = state.menu;
  root.innerHTML = `
    <header class="appbar">
      <div class="loc"><small>Deliver to</small><b>${esc(state.menu.customer.address)} ▾</b></div>
      ${logo('', '/app')}
    </header>
    <main class="screen"><div class="content">
      <div class="hero">
        <div class="emoji">🍜</div>
        <h2>${esc(restaurant.name)}</h2>
        <div class="meta"><span>★ ${restaurant.rating}</span><span>${esc(restaurant.area)}</span><span>${esc(restaurant.eta)}</span><span>Delivery ${yen(isPlus() ? 0 : state.plus.deliveryFee)}</span></div>
      </div>
      <button class="plus-banner ${isPlus() ? 'member' : ''}" id="plus">
        <span class="plus-mark">+</span>
        <span class="grow">${
          isPlus()
            ? `<b>FoodNow+ member</b><small>¥0 delivery on orders over ${yen(state.plus.minSubtotal)}</small>`
            : `<b>¥0 delivery with FoodNow+</b><small>${yen(state.plus.price)}/month · orders over ${yen(state.plus.minSubtotal)}</small>`
        }</span>
        <span class="chev">›</span>
      </button>
      <div class="chips"><span class="chip on">Popular</span><span class="chip">Ramen</span><span class="chip">Sides</span><span class="chip">Drinks</span></div>
      <p class="section-t">Menu</p>
      <div class="card list" id="menu">
        ${menu
          .map(
            (m) => `
          <div class="dish list-item" data-id="${m.id}">
            <div class="pic">${m.emoji}</div>
            <div class="grow"><div class="t">${esc(m.name)}</div><div class="s">${esc(m.desc)}</div><div class="p">${yen(m.price)}</div></div>
            <div class="stepper"><button data-d="-1" aria-label="Remove one">−</button><span>0</span><button class="add" data-d="1" aria-label="Add one">+</button></div>
          </div>`,
          )
          .join('')}
      </div>
    </div></main>
    <div class="bottom-bar"><button class="btn orange block cart-btn" id="toCart"><span class="count" id="count"></span><span>View cart</span><span id="total"></span></button></div>`;

  root.querySelector('#menu').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-d]');
    if (!b) return;
    const id = b.closest('[data-id]').dataset.id;
    state.cart[id] = Math.max(0, (state.cart[id] || 0) + Number(b.dataset.d));
    if (!state.cart[id]) delete state.cart[id];
    refreshCart();
  });
  root.querySelector('#toCart').onclick = showCheckout;
  root.querySelector('#plus').onclick = showPlus;
  refreshCart();
}

async function refreshCart() {
  for (const el of root.querySelectorAll('[data-id]')) {
    el.querySelector('.stepper span').textContent = state.cart[el.dataset.id] || 0;
  }
  const count = Object.values(state.cart).reduce((a, b) => a + b, 0);
  root.querySelector('#count').textContent = count;
  root.querySelector('#toCart').disabled = count === 0;
  state.quote = await post('/api/quote', { cart: state.cart });
  const total = root.querySelector('#total');
  if (total) total.textContent = count ? yen(state.quote.total) : '';
}

// ---------------- Checkout ----------------
/** What the customer pays for: the lines, the delivery fee and the total. */
const orderSummary = (q) => `
        <div class="row" style="margin-bottom:8px"><b>${esc(state.menu.restaurant.name)}</b><span class="muted" style="font-size:13px">${esc(state.menu.restaurant.eta)}</span></div>
        ${q.lines.map((l) => `<div class="sum-row"><span>${esc(l.name)} × ${l.qty}</span><span>${yen(l.amount)}</span></div>`).join('')}
        <div class="sum-row">${feeLabel(q)}${feeCell(q)}</div>
        <div class="sum-row total"><span>Total</span><span>${yen(q.total)}</span></div>`;

async function showCheckout() {
  if (state.checkingOut) return; // ignore double taps
  state.checkingOut = true;
  setTimeout(() => (state.checkingOut = false), 1500);
  state.screen = 'checkout';
  state.orderId = null;
  window.scrollTo(0, 0);
  root.innerHTML = `
    <header class="appbar solid">
      <button class="icon-btn flat" id="back" aria-label="Back">←</button>
      <h1>Checkout</h1>
    </header>
    <main class="screen"><div class="content">
      <div class="card" id="summary">${orderSummary(state.quote)}</div>
      <p class="section-t">Payment method</p>
      ${paymentCard()}
    </div></main>
    <div class="bottom-bar"><button class="btn block pay-btn" id="pay" disabled>${payLabel()}</button></div>`;
  root.querySelector('#back').onclick = () => {
    if (state.orderId) abandon(state.orderId);
    showMenu();
  };
  wireCopyButton();
  const card = root.querySelector('#paycard');

  try {
    // One order = one Checkout Session for the full amount, created on the server.
    const { orderId, clientSecret, quote } = await post('/api/orders', { cart: state.cart });
    if (!card.isConnected) return abandon(orderId); // the customer already left this screen
    state.orderId = orderId;
    announce('order', { id: orderId });
    // The server's prices are the ones charged. Show them, in case the cart
    // changed after the last quote reached this page.
    state.quote = quote;
    root.querySelector('#summary').innerHTML = orderSummary(quote);
    root.querySelector('#pay').textContent = payLabel();

    const source = await orderPayment(clientSecret);
    if (!card.isConnected) return;
    mountPaymentForm({
      source,
      button: root.querySelector('#pay'),
      label: payLabel,
      walletButton: 'order',
      onPaid() {
        state.orderId = null;
        history.replaceState(null, '', `/app?order=${orderId}`);
        showTracking(orderId);
      },
    });
  } catch (e) {
    showFormError(e.message);
  }
}

/** Close the unpaid order of a checkout the customer left. The server never refunds here. */
function abandon(orderId) {
  post(`/api/orders/${orderId}/abandon`)
    .then(() => announce('order-updated', { id: orderId }))
    .catch(() => {});
}

// ---------------- FoodNow+ (delivery pass, Stripe Billing) ----------------
const joinLabel = () => `Start FoodNow+ · ${yen(state.plus.price)}/month`;

async function showPlus() {
  stopPolling();
  state.screen = 'plus';
  window.scrollTo(0, 0);
  const p = state.plus;
  const benefits = [
    `¥0 delivery on orders over ${yen(p.minSubtotal)}`,
    'Cancel anytime',
    `${yen(p.price)} per month, renews monthly`,
  ];
  const head = `
    <header class="appbar solid">
      <button class="icon-btn flat" id="back" aria-label="Back">←</button>
      <h1>FoodNow+</h1>
    </header>`;
  const hero = `
      <div class="plus-hero">
        <span class="plus-mark big">+</span>
        <h2>FoodNow+</h2>
        <p>The delivery pass that makes delivery ¥0</p>
      </div>
      <div class="card list">${benefits.map((b) => `<div class="list-item"><span class="tick">✓</span><span class="grow">${esc(b)}</span></div>`).join('')}</div>`;

  if (isPlus()) {
    const renews = p.renewsAt ? `Renews ${fmtDay(p.renewsAt)} · ${yen(p.price)}` : '';
    root.innerHTML = `${head}
      <main class="screen"><div class="content">${hero}
        <div class="card">
          <div class="row"><b>You are a member</b><span class="badge green">Active</span></div>
          <p class="muted" style="margin:6px 0 0;font-size:13px">${renews}</p>
        </div>
        <button class="btn ghost block sm" id="leave">Cancel FoodNow+</button>
      </div></main>`;
    root.querySelector('#back').onclick = showMenu;
    root.querySelector('#leave').onclick = async (e) => {
      e.currentTarget.innerHTML = '<span class="spinner"></span>';
      try {
        state.plus = await post('/api/plus/cancel');
        announce('plus-updated');
        toast('FoodNow+ canceled');
      } catch (err) {
        toast(err.message, 'error');
      }
      showMenu();
    };
    return;
  }

  root.innerHTML = `${head}
    <main class="screen"><div class="content">${hero}
      <p class="section-t">Payment method</p>
      ${paymentCard()}
    </div></main>
    <div class="bottom-bar"><button class="btn orange block pay-btn" id="join" disabled>${joinLabel()}</button></div>`;
  root.querySelector('#back').onclick = showMenu;
  wireCopyButton();
  const card = root.querySelector('#paycard');

  try {
    // The server creates the Customer and the Subscription; the first month is paid here.
    const { clientSecret } = await post('/api/plus/subscribe');
    if (!card.isConnected) return; // the customer already left this screen
    mountPaymentForm({
      source: subscriptionPayment(clientSecret, `${location.origin}/app`),
      button: root.querySelector('#join'),
      label: joinLabel,
      walletButton: 'subscribe',
      onPaid: welcomePlus,
    });
  } catch (e) {
    showFormError(e.message);
  }
}

async function welcomePlus() {
  // The subscription turns active once its first invoice is paid.
  for (let i = 0; i < 10 && !isPlus(); i++) {
    state.plus = await api('/api/plus');
    if (!isPlus()) await new Promise((r) => setTimeout(r, 800));
  }
  announce('plus-updated');
  toast(
    isPlus()
      ? 'Welcome to FoodNow+. Delivery is now ¥0'
      : 'Still confirming. Please reopen in a moment',
  );
  showMenu();
}

// ---------------- Tracking ----------------
// The four steps of an order: [title, what is happening].
const steps = () => [
  ['Order received', 'Payment complete'],
  ['Preparing', `${state.menu.restaurant.name} is preparing your order`],
  ['On the way', 'Your courier is on the way'],
  ['Delivered', 'Enjoy your meal'],
];

function renderTrackingShell() {
  root.innerHTML = `
    <header class="appbar solid">
      <button class="icon-btn flat" id="home" aria-label="Home">✕</button>
      <h1>Your order</h1>
    </header>
    <main class="screen"><div class="content" id="track"><div class="row" style="justify-content:center;padding:40px"><span class="spinner"></span></div></div></main>`;
  root.querySelector('#home').onclick = () => {
    history.replaceState(null, '', '/app');
    state.cart = { ...state.menu.defaultCart };
    showMenu();
  };
}

async function showTracking(orderId) {
  state.screen = 'tracking';
  state.trackingId = orderId;
  renderTrackingShell();
  stopPolling();
  await refreshTracking();
  state.timer = setInterval(refreshTracking, 2500);
}

async function refreshTracking() {
  const id = state.trackingId;
  if (state.screen !== 'tracking' || !id) return;
  try {
    const order = await api(`/api/orders/${id}`);
    // The user may have left this screen while the request was in flight.
    if (state.screen !== 'tracking' || state.trackingId !== id) return;
    renderTracking(order);
  } catch (e) {
    toast(e.message, 'error');
  }
}

function renderTracking(o) {
  const el = root.querySelector('#track');
  if (!el) return;
  const failed = ['refunded', 'canceled'].includes(o.status);
  // Offer FoodNow+ to a non-member who just paid a delivery fee the pass would
  // have covered (the order is over the pass's minimum).
  const offerPlus =
    !failed && !isPlus() && o.deliveryFee > 0 && o.subtotal >= state.plus.minSubtotal;
  // How many of the four steps are complete; the next one is "now".
  const doneCount = { awaiting_payment: 0, paid: 1, picked_up: 2, delivered: 4 }[o.status] ?? 0;
  const eta =
    {
      awaiting_payment: 'Confirming payment',
      paid: 'Arriving in 25 min',
      picked_up: 'Arriving in 8 min',
      delivered: 'Delivered',
    }[o.status] ?? status(o.status).label;
  if (o.status === 'awaiting_payment' && o.paymentFailed) {
    stopPolling();
    el.innerHTML = `
      <div class="card" style="text-align:center;padding:28px 20px">
        <div style="font-size:44px">⚠️</div>
        <p class="eta" style="font-size:20px;margin:8px 0">The payment did not go through</p>
        <p class="muted" style="margin:0 0 16px;font-size:13px">You have not been charged. Please try again or use another method.</p>
        <button class="btn block" id="retry">Back to checkout</button>
      </div>`;
    el.querySelector('#retry').onclick = () => {
      history.replaceState(null, '', '/app');
      abandon(o.id);
      state.checkingOut = false;
      showCheckout();
    };
    return;
  }
  el.innerHTML = `
    <div class="map" data-s="${o.status}">
      <span class="pin" style="left:18%;top:78%">🏮</span>
      <span class="pin" style="left:80%;top:36%">🏠</span>
      <span class="rider">${o.status === 'delivered' ? '✅' : '🛵'}</span>
    </div>
    <div class="card">
      <p class="muted" style="margin:0;font-size:12px">Order ${esc(o.id)}</p>
      <p class="eta">${esc(eta)}</p>
      ${failed ? `<p class="err">${esc(status(o.status).label)}</p>` : ''}
    </div>
    ${
      failed
        ? ''
        : `<div class="card steps">${steps()
            .map(([title, sub], i) => {
              const done = i < doneCount;
              const cls = done ? 'done' : i === doneCount ? 'now' : '';
              return `<div class="step ${cls}"><div class="dot">${done ? '✓' : ''}</div><div><div class="t">${esc(title)}</div><div class="s">${esc(sub)}</div></div></div>`;
            })
            .join('')}</div>`
    }
    ${
      offerPlus
        ? `<button class="plus-banner" id="offer">
            <span class="plus-mark">+</span>
            <span class="grow"><b>This delivery could have been ¥0</b><small>You paid ${yen(o.deliveryFee)} for delivery. FoodNow+ is ${yen(state.plus.price)}/month</small></span>
            <span class="chev">›</span>
          </button>`
        : ''
    }
    <div class="card">
      ${o.lines.map((l) => `<div class="sum-row"><span>${esc(l.name)} × ${l.qty}</span><span>${yen(l.amount)}</span></div>`).join('')}
      <div class="sum-row">${feeLabel(o)}${feeCell(o)}</div>
      <div class="sum-row total"><span>Paid</span><span>${yen(o.total)}</span></div>
    </div>`;
  if (offerPlus) {
    el.querySelector('#offer').onclick = () => {
      history.replaceState(null, '', '/app');
      showPlus();
    };
  }
}

function stopPolling() {
  clearInterval(state.timer);
  state.timer = null;
}
