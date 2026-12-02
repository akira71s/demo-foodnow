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
  t,
  lang,
  onLang,
  applyLang,
  langToggle,
  itemName,
  logo,
} from './common.js';

const root = document.getElementById('root');
const state = {
  cfg: null,
  menu: null,
  cart: {},
  quote: null,
  stripe: null,
  elements: null,
  timer: null,
  screen: null,
  plus: null,
  trackingId: null,
  order: null, // { id, clientSecret } of the order on the checkout screen
  lastOrder: null,
};

const params = new URLSearchParams(location.search);

// Text that appears on several screens.
const L = {
  deliveryFee: { ja: '配送料', en: 'Delivery fee' },
  total: { ja: '合計', en: 'Total' },
  pay: (n) => t(`${yen(n)} を支払う`, `Pay ${yen(n)}`),
};
const restName = () => t(state.menu.restaurant.name, state.menu.restaurant.nameEn);
const restEta = () => t(state.menu.restaurant.eta, state.menu.restaurant.etaEn);
// data-ja / data-en pair for static text that must switch without a re-render.
const bi = (ja, en) => `data-ja="${esc(ja)}" data-en="${esc(en)}"`;
const isPlus = () => Boolean(state.plus?.active);
// Delivery fee cell: members see the list price struck through, then ¥0.
const feeCell = (q) =>
  q.plus
    ? `<span><s class="muted">${yen(q.listDeliveryFee)}</s> <b class="plus-free">${yen(0)}</b></span>`
    : `<span>${yen(q.deliveryFee)}</span>`;
const feeLabel = (q) =>
  q.plus
    ? `<span><span ${bi(L.deliveryFee.ja, L.deliveryFee.en)}></span> <span class="plus-tag">FoodNow+</span></span>`
    : `<span ${bi(L.deliveryFee.ja, L.deliveryFee.en)}></span>`;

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

/** An order: a Checkout Session. The fields use the language Stripe.js was loaded with. */
async function orderPayment(clientSecret) {
  const checkout = state.stripe.initCheckoutElementsSdk({
    clientSecret,
    elementsOptions: ELEMENTS_STYLE,
  });
  const loaded = await checkout.loadActions();
  if (loaded.type === 'error') throw new Error(loaded.error.message);
  state.elements = null;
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
  const elements = state.stripe.elements({ clientSecret, locale: lang, ...ELEMENTS_STYLE });
  state.elements = elements;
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
        <div class="divider" id="or" ${bi('または別の方法で支払う', 'Or pay another way')}></div>
        <div id="payment"><div class="row muted" style="justify-content:center;padding:24px"><span class="spinner"></span></div></div>
        <div class="test-hint"><span ${bi('テスト環境 · カード 4242 4242 4242 4242', 'Test mode · card 4242 4242 4242 4242')}></span><button id="copy" ${bi('コピー', 'Copy')}></button></div>
        <div class="err" id="err"></div>
      </div>`;

function wireCopyButton() {
  root.querySelector('#copy').onclick = () => {
    navigator.clipboard?.writeText('4242424242424242');
    toast(t('テストカード番号をコピーしました', 'Test card number copied'));
  };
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
    button.innerHTML = `<span class="spinner"></span> ${t('処理中…', 'Processing…')}`;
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
    if (or) {
      or.dataset.ja = 'お支払い情報';
      or.dataset.en = 'Payment details';
      applyLang(or.parentElement);
    }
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

onLang(() => {
  if (state.screen === 'menu') showMenu();
  else if (state.screen === 'tracking') {
    renderTrackingShell();
    if (state.lastOrder) renderTracking(state.lastOrder);
  } else if (state.screen === 'checkout') {
    applyLang(root);
    const pay = root.querySelector('#pay');
    if (pay && !pay.querySelector('.spinner')) pay.textContent = L.pay(state.quote.total);
    root.querySelectorAll('[data-line]').forEach((el) => {
      const l = state.quote.lines[Number(el.dataset.line)];
      el.textContent = `${itemName(l)} × ${l.qty}`;
    });
    root.querySelector('#restName').textContent = restName();
    root.querySelector('#restEta').textContent = restEta();
    switchOrderLanguage();
  } else if (state.screen === 'plus') {
    if (isPlus()) return showPlus();
    applyLang(root);
    const b = root.querySelector('#join');
    if (b && !b.querySelector('.spinner')) b.textContent = joinLabel();
    state.elements?.update({ locale: lang });
  }
});

async function init() {
  [state.cfg, state.menu, state.plus] = await Promise.all([
    api('/api/config'),
    api('/api/menu'),
    api('/api/plus'),
  ]);
  state.stripe = Stripe(state.cfg.publishableKey, { locale: lang });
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
      <div class="loc"><small>${t('お届け先', 'Deliver to')}</small><b>${esc(t(state.menu.customer.address, state.menu.customer.addressEn))} ▾</b></div>
      ${langToggle()}
      ${logo('', '/app')}
    </header>
    <main class="screen"><div class="content">
      <div class="hero">
        <div class="emoji">🍜</div>
        <h2>${esc(restName())}</h2>
        <div class="meta"><span>★ ${restaurant.rating}</span><span>${esc(t(restaurant.area, restaurant.areaEn))}</span><span>${esc(restEta())}</span><span>${t('配送料', 'Delivery')} ${yen(isPlus() ? 0 : state.plus.deliveryFee)}</span></div>
      </div>
      <button class="plus-banner ${isPlus() ? 'member' : ''}" id="plus">
        <span class="plus-mark">+</span>
        <span class="grow">${
          isPlus()
            ? `<b>${t('FoodNow+ 会員', 'FoodNow+ member')}</b><small>${t(`${yen(state.plus.minSubtotal)} 以上の注文で配送料 ¥0`, `¥0 delivery on orders over ${yen(state.plus.minSubtotal)}`)}</small>`
            : `<b>${t('FoodNow+ で配送料 ¥0', '¥0 delivery with FoodNow+')}</b><small>${t(`月額 ${yen(state.plus.price)} · ${yen(state.plus.minSubtotal)} 以上の注文が対象`, `${yen(state.plus.price)}/month · orders over ${yen(state.plus.minSubtotal)}`)}</small>`
        }</span>
        <span class="chev">›</span>
      </button>
      <div class="chips"><span class="chip on">${t('人気', 'Popular')}</span><span class="chip">${t('ラーメン', 'Ramen')}</span><span class="chip">${t('サイド', 'Sides')}</span><span class="chip">${t('ドリンク', 'Drinks')}</span></div>
      <p class="section-t">${t('メニュー', 'Menu')}</p>
      <div class="card list" id="menu">
        ${menu
          .map(
            (m) => `
          <div class="dish list-item" data-id="${m.id}">
            <div class="pic">${m.emoji}</div>
            <div class="grow"><div class="t">${esc(itemName(m))}</div><div class="s">${esc(t(m.desc, m.descEn))}</div><div class="p">${yen(m.price)}</div></div>
            <div class="stepper"><button data-d="-1" aria-label="${t('減らす', 'Remove one')}">−</button><span>0</span><button class="add" data-d="1" aria-label="${t('増やす', 'Add one')}">+</button></div>
          </div>`,
          )
          .join('')}
      </div>
    </div></main>
    <div class="bottom-bar"><button class="btn orange block cart-btn" id="toCart"><span class="count" id="count"></span><span>${t('カートを見る', 'View cart')}</span><span id="total"></span></button></div>`;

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
async function showCheckout() {
  if (state.checkingOut) return; // ignore double taps
  state.checkingOut = true;
  state.order = null;
  setTimeout(() => (state.checkingOut = false), 1500);
  state.screen = 'checkout';
  window.scrollTo(0, 0);
  const q = state.quote;
  root.innerHTML = `
    <header class="appbar solid">
      <button class="icon-btn flat" id="back" aria-label="Back">←</button>
      <h1 ${bi('お支払い', 'Checkout')}></h1>${langToggle()}
    </header>
    <main class="screen"><div class="content">
      <div class="card">
        <div class="row" style="margin-bottom:8px"><b id="restName"></b><span class="muted" style="font-size:13px" id="restEta"></span></div>
        ${q.lines.map((l, i) => `<div class="sum-row"><span data-line="${i}"></span><span>${yen(l.amount)}</span></div>`).join('')}
        <div class="sum-row">${feeLabel(q)}${feeCell(q)}</div>
        <div class="sum-row total"><span ${bi(L.total.ja, L.total.en)}></span><span>${yen(q.total)}</span></div>
      </div>
      <p class="section-t" ${bi('支払い方法', 'Payment method')}></p>
      ${paymentCard()}
    </div></main>
    <div class="bottom-bar"><button class="btn block pay-btn" id="pay" disabled>${L.pay(q.total)}</button></div>`;
  applyLang(root);
  root.querySelectorAll('[data-line]').forEach((el) => {
    const l = q.lines[Number(el.dataset.line)];
    el.textContent = `${itemName(l)} × ${l.qty}`;
  });
  root.querySelector('#restName').textContent = restName();
  root.querySelector('#restEta').textContent = restEta();

  root.querySelector('#back').onclick = showMenu;
  wireCopyButton();

  // One order = one Checkout Session for the full amount, created on the server.
  try {
    const created = await post('/api/orders', { cart: state.cart, locale: lang });
    state.order = { id: created.orderId, clientSecret: created.clientSecret };
    announce('order', { id: created.orderId });
    await mountOrderForm(state.order);
  } catch (e) {
    root.querySelector('#payment').innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}

async function mountOrderForm({ id, clientSecret }) {
  mountPaymentForm({
    source: await orderPayment(clientSecret),
    button: root.querySelector('#pay'),
    label: () => L.pay(state.quote.total),
    walletButton: 'order',
    onPaid() {
      history.replaceState(null, '', `/app?order=${id}`);
      showTracking(id);
    },
  });
}

/**
 * With a Checkout Session the fields cannot change language in place, so the
 * form is mounted again from a Stripe.js instance in the new language.
 */
function switchOrderLanguage() {
  if (!state.order) return;
  state.stripe = Stripe(state.cfg.publishableKey, { locale: lang });
  root.querySelector('#pay').disabled = true;
  root.querySelector('#paycard').outerHTML = paymentCard();
  applyLang(root);
  wireCopyButton();
  mountOrderForm(state.order).catch((e) => toast(e.message, 'error'));
}

// ---------------- FoodNow+ (delivery pass, Stripe Billing) ----------------
const joinLabel = () =>
  t(
    `FoodNow+ を始める · 月額 ${yen(state.plus.price)}`,
    `Start FoodNow+ · ${yen(state.plus.price)}/month`,
  );

async function showPlus() {
  stopPolling();
  state.screen = 'plus';
  window.scrollTo(0, 0);
  const p = state.plus;
  const benefits = [
    [
      `${yen(p.minSubtotal)} 以上の注文で配送料 ¥0`,
      `¥0 delivery on orders over ${yen(p.minSubtotal)}`,
    ],
    ['いつでも解約できます', 'Cancel anytime'],
    [`月額 ${yen(p.price)}、毎月自動更新`, `${yen(p.price)} per month, renews monthly`],
  ];
  const head = `
    <header class="appbar solid">
      <button class="icon-btn flat" id="back" aria-label="Back">←</button>
      <h1>FoodNow+</h1>${langToggle()}
    </header>`;
  const hero = `
      <div class="plus-hero">
        <span class="plus-mark big">+</span>
        <h2>FoodNow+</h2>
        <p ${bi('配送料がずっと ¥0 になる配送パス', 'The delivery pass that makes delivery ¥0')}></p>
      </div>
      <div class="card list">${benefits.map(([ja, en]) => `<div class="list-item"><span class="tick">✓</span><span class="grow" ${bi(ja, en)}></span></div>`).join('')}</div>`;

  if (isPlus()) {
    const renews = p.renewsAt ? fmtDay(p.renewsAt) : '';
    root.innerHTML = `${head}
      <main class="screen"><div class="content">${hero}
        <div class="card">
          <div class="row"><b>${t('会員です', 'You are a member')}</b><span class="badge green">${t('有効', 'Active')}</span></div>
          <p class="muted" style="margin:6px 0 0;font-size:13px">${renews ? t(`次回の更新: ${renews} · ${yen(p.price)}`, `Renews ${renews} · ${yen(p.price)}`) : ''}</p>
        </div>
        <button class="btn ghost block sm" id="leave">${t('FoodNow+ を解約する', 'Cancel FoodNow+')}</button>
      </div></main>`;
    applyLang(root);
    root.querySelector('#back').onclick = showMenu;
    root.querySelector('#leave').onclick = async (e) => {
      e.currentTarget.innerHTML = '<span class="spinner"></span>';
      try {
        state.plus = await post('/api/plus/cancel');
        announce('plus-updated');
        toast(t('FoodNow+ を解約しました', 'FoodNow+ canceled'));
      } catch (err) {
        toast(err.message, 'error');
      }
      showMenu();
    };
    return;
  }

  root.innerHTML = `${head}
    <main class="screen"><div class="content">${hero}
      <p class="section-t" ${bi('支払い方法', 'Payment method')}></p>
      ${paymentCard()}
    </div></main>
    <div class="bottom-bar"><button class="btn orange block pay-btn" id="join" disabled>${joinLabel()}</button></div>`;
  applyLang(root);
  root.querySelector('#back').onclick = showMenu;
  wireCopyButton();

  // The server creates the Customer and the Subscription; the first month is paid here.
  let sub;
  try {
    sub = await post('/api/plus/subscribe');
  } catch (e) {
    root.querySelector('#payment').innerHTML = `<p class="err">${esc(e.message)}</p>`;
    return;
  }
  mountPaymentForm({
    source: subscriptionPayment(sub.clientSecret, `${location.origin}/app`),
    button: root.querySelector('#join'),
    label: joinLabel,
    walletButton: 'subscribe',
    onPaid: welcomePlus,
  });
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
      ? t(
          'FoodNow+ へようこそ。配送料が ¥0 になりました',
          'Welcome to FoodNow+. Delivery is now ¥0',
        )
      : t(
          '確認中です。少し待ってから開き直してください',
          'Still confirming. Please reopen in a moment',
        ),
  );
  showMenu();
}

// ---------------- Tracking ----------------
const steps = () => {
  const { name, nameEn } = state.menu.restaurant;
  return [
    {
      t: ['注文を受け付けました', 'Order received'],
      s: ['お支払いが完了しました', 'Payment complete'],
    },
    {
      t: ['調理中', 'Preparing'],
      s: [`${name}が準備しています`, `${nameEn} is preparing your order`],
    },
    { t: ['配達中', 'On the way'], s: ['配達員が向かっています', 'Your courier is on the way'] },
    { t: ['お届け完了', 'Delivered'], s: ['ご利用ありがとうございました', 'Enjoy your meal'] },
  ];
};

function renderTrackingShell() {
  root.innerHTML = `
    <header class="appbar solid">
      <button class="icon-btn flat" id="home" aria-label="Home">✕</button>
      <h1>${t('注文状況', 'Your order')}</h1>${langToggle()}
    </header>
    <main class="screen"><div class="content" id="track"><div class="row" style="justify-content:center;padding:40px"><span class="spinner"></span></div></div></main>`;
  root.querySelector('#home').onclick = () => {
    history.replaceState(null, '', '/app');
    state.cart = { ...state.menu.defaultCart };
    state.lastOrder = null;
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
    state.lastOrder = order;
    renderTracking(order);
  } catch (e) {
    toast(e.message, 'error');
  }
}

function renderTracking(o) {
  const el = root.querySelector('#track');
  if (!el) return;
  const failed = ['refunded', 'canceled'].includes(o.status);
  // How many of the four steps are complete; the next one is "now".
  const doneCount = { awaiting_payment: 0, paid: 1, picked_up: 2, delivered: 4 }[o.status] ?? 0;
  const etaText = {
    awaiting_payment: ['支払いを確認中', 'Confirming payment'],
    paid: ['到着予定 25分', 'Arriving in 25 min'],
    picked_up: ['到着予定 8分', 'Arriving in 8 min'],
    delivered: ['お届けしました', 'Delivered'],
  }[o.status];
  const eta = etaText ? t(...etaText) : status(o.status).label;
  if (o.status === 'awaiting_payment' && o.paymentFailed) {
    stopPolling();
    el.innerHTML = `
      <div class="card" style="text-align:center;padding:28px 20px">
        <div style="font-size:44px">⚠️</div>
        <p class="eta" style="font-size:20px;margin:8px 0">${t('お支払いが完了しませんでした', 'The payment did not go through')}</p>
        <p class="muted" style="margin:0 0 16px;font-size:13px">${t('請求は発生していません。別の方法でもう一度お試しください。', 'You have not been charged. Please try again or use another method.')}</p>
        <button class="btn block" id="retry">${t('お支払いに戻る', 'Back to checkout')}</button>
      </div>`;
    el.querySelector('#retry').onclick = () => {
      history.replaceState(null, '', '/app');
      state.lastOrder = null;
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
      <p class="muted" style="margin:0;font-size:12px">${t('注文番号', 'Order')} ${esc(o.id)}</p>
      <p class="eta">${esc(eta)}</p>
      ${failed ? `<p class="err">${esc(status(o.status).label)}</p>` : ''}
    </div>
    ${
      failed
        ? ''
        : `<div class="card steps">${steps()
            .map((s, i) => {
              const done = i < doneCount;
              const cls = done ? 'done' : i === doneCount ? 'now' : '';
              return `<div class="step ${cls}"><div class="dot">${done ? '✓' : ''}</div><div><div class="t">${t(...s.t)}</div><div class="s">${esc(t(...s.s))}</div></div></div>`;
            })
            .join('')}</div>`
    }
    <div class="card">
      ${o.lines.map((l) => `<div class="sum-row"><span>${esc(itemName(l))} × ${l.qty}</span><span>${yen(l.amount)}</span></div>`).join('')}
      <div class="sum-row"><span>${t(L.deliveryFee)}${o.plus ? ' <span class="plus-tag">FoodNow+</span>' : ''}</span>${feeCell(o)}</div>
      <div class="sum-row total"><span>${t('お支払い済み', 'Paid')}</span><span>${yen(o.total)}</span></div>
    </div>`;
}

function stopPolling() {
  clearInterval(state.timer);
  state.timer = null;
}
