import {
  api,
  post,
  yen,
  toast,
  esc,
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
  order: null,
  stripe: null,
  elements: null,
  timer: null,
  screen: null,
  plus: null,
  trackingId: null,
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

/** Stripe Elements with the app's look, for an order or for the FoodNow+ sign-up. */
function makeElements(clientSecret) {
  return state.stripe.elements({
    clientSecret,
    locale: lang,
    fonts: [
      {
        cssSrc:
          'https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;700&display=swap',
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
  });
}

init().catch((e) => toast(e.message, 'error'));

// Membership changed in another screen (e.g. canceled from Ops): refresh the menu.
onAnnounce(async (m) => {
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
    state.elements?.update({ locale: lang });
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
      <div class="loc"><small>${t('お届け先', 'Deliver to')}</small><b>${t('渋谷区神宮前 3-1', 'Jingumae, Shibuya')} ▾</b></div>
      ${langToggle()}
      ${logo('', '/app')}
    </header>
    <main class="screen"><div class="content">
      <div class="hero">
        <div class="emoji">🍜</div>
        <h2>${esc(restName())}</h2>
        <div class="meta"><span>★ ${restaurant.rating}</span><span>${esc(t(restaurant.area, restaurant.areaEn))}</span><span>${esc(restEta())}</span><span>${t('配送料', 'Delivery')} ${isPlus() ? '¥0' : '¥300'}</span></div>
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
      <div class="card" style="display:flex;flex-direction:column;gap:14px">
        <div id="express"></div>
        <div class="divider" id="or" ${bi('またはカードで支払う', 'Or pay with card')}></div>
        <div id="payment"><div class="row muted" style="justify-content:center;padding:24px"><span class="spinner"></span></div></div>
        <div class="test-hint"><span ${bi('テスト環境 · カード 4242 4242 4242 4242', 'Test mode · card 4242 4242 4242 4242')}></span><button id="copy" ${bi('コピー', 'Copy')}></button></div>
        <div class="err" id="err"></div>
      </div>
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
  root.querySelector('#copy').onclick = () => {
    navigator.clipboard?.writeText('4242424242424242');
    toast(t('テストカード番号をコピーしました', 'Test card number copied'));
  };

  // One order = one PaymentIntent for the full amount, created on the server.
  let created;
  try {
    created = await post('/api/orders', { cart: state.cart });
  } catch (e) {
    root.querySelector('#payment').innerHTML = `<p class="err">${esc(e.message)}</p>`;
    return;
  }
  state.order = { id: created.orderId, clientSecret: created.clientSecret };
  announce('order', { id: created.orderId });

  const elements = makeElements(created.clientSecret);
  state.elements = elements;

  // Apple Pay / Google Pay buttons
  const express = elements.create('expressCheckout', {
    buttonHeight: 48,
    buttonType: { applePay: 'order', googlePay: 'order' },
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
    if (!availablePaymentMethods) {
      root.querySelector('#express')?.classList.add('hidden');
      const or = root.querySelector('#or');
      if (or) {
        or.dataset.ja = 'お支払い情報';
        or.dataset.en = 'Payment details';
        applyLang(or.parentElement);
      }
    }
  });
  express.on('confirm', () => confirm());
  express.mount('#express');

  // Cards (and any other method enabled in the Dashboard for JPY)
  const payment = elements.create('payment', {
    // Tabs keep every method (card, PayPay…) visible at the top of a phone screen.
    layout: { type: 'tabs', defaultCollapsed: false },
    wallets: { applePay: 'never', googlePay: 'never' },
  });
  payment.on('ready', () => {
    const pay = root.querySelector('#pay');
    if (pay) pay.disabled = false;
  });
  payment.mount('#payment');

  root.querySelector('#pay').onclick = async () => {
    const { error } = await elements.submit();
    if (error) return showError(error.message);
    confirm();
  };
}

async function confirm() {
  const btn = root.querySelector('#pay');
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> ${t('処理中…', 'Processing…')}`;
  showError('');
  const { error } = await state.stripe.confirmPayment({
    elements: state.elements,
    clientSecret: state.order.clientSecret,
    confirmParams: { return_url: `${location.origin}/app?order=${state.order.id}` },
    redirect: 'if_required',
  });
  if (error) {
    btn.disabled = false;
    btn.textContent = L.pay(state.quote.total);
    return showError(error.message);
  }
  history.replaceState(null, '', `/app?order=${state.order.id}`);
  showTracking(state.order.id);
}

function showError(msg) {
  const el = root.querySelector('#err');
  if (el) el.textContent = msg || '';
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
    const renews = p.renewsAt
      ? new Date(p.renewsAt * 1000).toLocaleDateString(lang === 'en' ? 'en-US' : 'ja-JP', {
          month: 'long',
          day: 'numeric',
        })
      : '';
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
      <div class="card" style="display:flex;flex-direction:column;gap:14px">
        <div id="payment"><div class="row muted" style="justify-content:center;padding:24px"><span class="spinner"></span></div></div>
        <div class="test-hint"><span ${bi('テスト環境 · カード 4242 4242 4242 4242', 'Test mode · card 4242 4242 4242 4242')}></span><button id="copy" ${bi('コピー', 'Copy')}></button></div>
        <div class="err" id="err"></div>
      </div>
    </div></main>
    <div class="bottom-bar"><button class="btn orange block pay-btn" id="join" disabled>${joinLabel()}</button></div>`;
  applyLang(root);
  root.querySelector('#back').onclick = showMenu;
  root.querySelector('#copy').onclick = () => {
    navigator.clipboard?.writeText('4242424242424242');
    toast(t('テストカード番号をコピーしました', 'Test card number copied'));
  };

  // The server creates the Customer and the Subscription; the first month is paid here.
  let sub;
  try {
    sub = await post('/api/plus/subscribe');
  } catch (e) {
    root.querySelector('#payment').innerHTML = `<p class="err">${esc(e.message)}</p>`;
    return;
  }
  const elements = makeElements(sub.clientSecret);
  state.elements = elements;
  const payment = elements.create('payment', {
    layout: {
      type: 'accordion',
      defaultCollapsed: false,
      radios: 'never',
      spacedAccordionItems: true,
    },
  });
  payment.on('ready', () => {
    const b = root.querySelector('#join');
    if (b) b.disabled = false;
  });
  payment.mount('#payment');

  root.querySelector('#join').onclick = async () => {
    const btn = root.querySelector('#join');
    const { error: invalid } = await elements.submit();
    if (invalid) return showError(invalid.message);
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> ${t('処理中…', 'Processing…')}`;
    showError('');
    const { error } = await state.stripe.confirmPayment({
      elements,
      clientSecret: sub.clientSecret,
      confirmParams: { return_url: `${location.origin}/app` },
      redirect: 'if_required',
    });
    if (error) {
      btn.disabled = false;
      btn.textContent = joinLabel();
      return showError(error.message);
    }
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
  };
}

// ---------------- Tracking ----------------
const STEPS = [
  {
    t: ['注文を受け付けました', 'Order received'],
    s: ['お支払いが完了しました', 'Payment complete'],
  },
  {
    t: ['調理中', 'Preparing'],
    s: ['麺処 さくらが準備しています', 'Menya Sakura is preparing your order'],
  },
  { t: ['配達中', 'On the way'], s: ['配達員が向かっています', 'Your courier is on the way'] },
  { t: ['お届け完了', 'Delivered'], s: ['ご利用ありがとうございました', 'Enjoy your meal'] },
];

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
  const tick = async () => {
    if (state.screen !== 'tracking' || state.trackingId !== orderId) return;
    try {
      state.lastOrder = await api(`/api/orders/${orderId}`);
      renderTracking(state.lastOrder);
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  stopPolling();
  await tick();
  state.timer = setInterval(tick, 2500);
  onAnnounce((m) => m.type === 'order-updated' && m.data?.id === orderId && tick());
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
        : `<div class="card steps">${STEPS.map((s, i) => {
            const done = i < doneCount;
            const cls = done ? 'done' : i === doneCount ? 'now' : '';
            return `<div class="step ${cls}"><div class="dot">${done ? '✓' : ''}</div><div><div class="t">${t(...s.t)}</div><div class="s">${t(...s.s)}</div></div></div>`;
          }).join('')}</div>`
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
