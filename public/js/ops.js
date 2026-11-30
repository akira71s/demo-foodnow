import {
  api,
  post,
  yen,
  toast,
  esc,
  fmtTime,
  status,
  announce,
  onAnnounce,
  t,
  onLang,
  applyLang,
  langToggle,
  itemName,
} from './common.js';

// Shorthand for the many lookups by element id on this page.
const byId = (id) => document.getElementById(id);
let orders = [];
let selected = null;
let last = { cfg: null, events: [], plus: null };
const paymentCache = {};
let busy = false;

const ROLE_LABEL = {
  restaurant: { ja: 'レストラン', en: 'Restaurant' },
  courier: { ja: '配達員', en: 'Courier' },
};

byId('lang').outerHTML = langToggle('dark');
applyLang();
refresh();
setInterval(refresh, 3000);
onAnnounce((m) => {
  if (m.type === 'order') selected = m.data.id;
  refresh();
});
onLang(() => renderAll());

byId('reset').onclick = async () => {
  if (
    !confirm(
      t(
        'デモの注文履歴を消去します(Stripe上のデータは残ります)。',
        'Clear the demo order list? (Data in Stripe stays.)',
      ),
    )
  )
    return;
  await post('/api/reset');
  selected = null;
  refresh();
};

async function refresh() {
  if (busy) return;
  try {
    const [cfg, list, events, plus] = await Promise.all([
      api('/api/config'),
      api('/api/orders'),
      api('/api/events'),
      api('/api/plus'),
    ]);
    last = { cfg, events, plus };
    orders = list;
    if (!selected || !orders.find((o) => o.id === selected)) selected = orders[0]?.id || null;
    renderAll();
  } catch (e) {
    console.error(e);
  }
}

function renderAll() {
  if (!last.cfg) return;
  byId('wh').textContent = last.cfg.webhook
    ? t('Webhook 署名検証 ON', 'Webhook signature check on')
    : t('Webhook 未設定(APIで確認)', 'No webhook (confirming via API)');
  renderOrders();
  renderDetail();
  renderEvents(last.events);
  renderAccounts(last.cfg.accounts);
  renderPlus(last.plus);
}

function renderOrders() {
  byId('orders').innerHTML = orders.length
    ? orders
        .map((o) => {
          const st = status(o.status);
          return `<button class="order ${o.id === selected ? 'sel' : ''}" data-id="${o.id}">
            <span class="id">${esc(o.id)}</span><span class="amt">${yen(o.total)}</span>
            <span class="meta">${fmtTime(o.createdAt)} · ${o.lines.map((l) => `${esc(itemName(l))}×${l.qty}`).join(t('、', ', '))}</span>
            <span><span class="badge ${st.badge}">${esc(st.label)}</span></span>
          </button>`;
        })
        .join('')
    : `<div class="empty">${t('まだ注文がありません', 'No orders yet')}</div>`;
  for (const b of byId('orders').querySelectorAll('.order')) {
    b.onclick = () => {
      selected = b.dataset.id;
      renderOrders();
      renderDetail();
    };
  }
}

async function renderDetail() {
  const o = orders.find((x) => x.id === selected);
  if (!o) {
    byId('detail').innerHTML =
      `<div class="empty">${t('消費者アプリで注文すると、ここに表示されます。', 'Orders from the customer app show up here.')}</div>`;
    return;
  }
  const s = o.split;
  const st = status(o.status);
  const sent = Object.fromEntries((o.links.transfers || []).map((x) => [x.role, x]));
  const pct = (n) => `${((n / o.total) * 100).toFixed(1)}%`;
  const isPaid = ['paid', 'picked_up', 'delivered', 'refunded'].includes(o.status);
  const pay = isPaid ? paymentCache[o.id] : null;

  byId('detail').innerHTML = `
    <h2><span>${esc(o.id)}${o.plus ? ' <span class="badge orange">FoodNow+</span>' : ''}</span><span class="badge ${st.badge}">${esc(st.label)}</span></h2>
    <div class="flow">
      <div class="node"><small>${t('消費者の支払い', 'Customer pays')}</small><b>${yen(o.total)}</b></div>
      <span class="arrow">→</span>
      <div class="node hub"><small>${t('Stripe上のFoodNow', 'FoodNow on Stripe')}</small><b>Payments · Radar · Connect</b></div>
      <span class="arrow">→</span>
      <div class="outs">
        ${['restaurant', 'courier']
          .map(
            (r) =>
              `<div class="out ${sent[r] ? 'sent' : ''}"><span>${t(ROLE_LABEL[r])}${sent[r] ? ` <span class="tick">✓ ${t('送金済み', 'Transferred')}</span>` : ''}</span><b>${yen(s[r])}</b></div>`,
          )
          .join('')}
        <div class="out keep"><span>${t('FoodNowに残る', 'FoodNow keeps')}</span><b>${yen(s.platform)}</b></div>
      </div>
    </div>
    <div class="bar"><span style="width:${pct(s.restaurant)}"></span><span style="width:${pct(s.courier)}"></span><span style="width:${pct(s.platform)}"></span></div>
    <div class="legend">
      <span><i style="background:var(--navy)"></i>${t(`レストラン(料理代 ${yen(o.subtotal)} − 手数料25%)`, `Restaurant (food ${yen(o.subtotal)} − 25% commission)`)}</span>
      <span><i style="background:var(--amber)"></i>${o.plus ? t('配達員(FoodNow が負担 · FoodNow+)', 'Courier (funded by FoodNow · FoodNow+)') : t('配達員(配送料)', 'Courier (delivery fee)')}</span>
      <span><i style="background:var(--orange)"></i>FoodNow</span>
    </div>

    <p class="muted" style="font-size:12px;margin:14px 0 0">${t(
      '配達員アプリの「お届け完了」で、送金が2件自動で作られます。下のボタンは手動操作用です。',
      'The courier app\'s "Mark as delivered" creates the 2 transfers. The buttons below are manual overrides.',
    )}</p>
    <div class="actions" style="margin-top:8px">
      <button class="btn sm ghost" id="pickup" ${o.status === 'paid' ? '' : 'disabled'}>🛵 ${t('配達開始', 'Picked up')}</button>
      <button class="btn sm ghost" id="deliver" ${['paid', 'picked_up'].includes(o.status) ? '' : 'disabled'}>✅ ${t('配達完了 → 送金2件', 'Delivered → 2 transfers')}</button>
      <button class="btn sm ghost" id="cancel" ${['awaiting_payment', 'paid', 'picked_up'].includes(o.status) ? '' : 'disabled'}>${t('キャンセル(返金)', 'Cancel (refund)')}</button>
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;margin-top:18px">
      <dl class="kv">
        <dt>${t('支払い方法', 'Payment method')}</dt><dd>${pay ? esc(methodText(pay)) : isPaid ? '…' : '—'}</dd>
        <dt>${t('Radar リスク', 'Radar risk')}</dt><dd>${pay?.radar ? `<span class="badge ${pay.radar.riskLevel === 'normal' ? 'green' : 'amber'}">${esc(pay.radar.riskLevel)}</span>${pay.radar.riskScore != null ? ` ${pay.radar.riskScore}` : ''}` : '—'}</dd>
        <dt>${t('Stripe 手数料', 'Stripe fee')}</dt><dd>${pay?.stripeFee != null ? yen(pay.stripeFee) : '—'}</dd>
        <dt>${t('FoodNow の純額', 'FoodNow net')}</dt><dd>${pay?.stripeFee != null ? yen(s.platform - pay.stripeFee) : '—'}</dd>
        <dt>${t('確認方法', 'Confirmed by')}</dt><dd>${o.paidVia === 'webhook' ? 'Webhook' : o.paidVia === 'api' ? t('API 読み取り', 'API read') : '—'}</dd>
      </dl>
      <div class="links">
        <div class="muted" style="font-size:12px;margin-bottom:6px">${t('Stripe ダッシュボード', 'Stripe Dashboard')}</div>
        ${o.links.payment ? `<a href="${o.links.payment}" target="_blank" rel="noopener">${t('支払い', 'Payment')} ↗</a>` : ''}
        ${(o.links.transfers || []).map((x) => `<a href="${x.url}" target="_blank" rel="noopener">${t(`送金(${ROLE_LABEL[x.role].ja})`, `Transfer (${ROLE_LABEL[x.role].en})`)} ↗</a>`).join('')}
        <div class="mono muted" style="margin-top:8px">transfer_group: ${esc(o.id)}</div>
      </div>
    </div>`;

  byId('pickup').onclick = () => act(o.id, 'pickup');
  byId('deliver').onclick = () =>
    act(o.id, 'deliver', t('送金を2件作成しました', 'Created 2 transfers'));
  byId('cancel').onclick = () => act(o.id, 'cancel', t('返金しました', 'Refunded'));

  if (isPaid && !paymentCache[o.id]) {
    try {
      paymentCache[o.id] = await api(`/api/orders/${o.id}/payment`);
      if (selected === o.id) renderDetail();
    } catch (e) {
      console.warn(e);
    }
  }
}

function methodText(p) {
  if (p.wallet)
    return `${{ apple_pay: 'Apple Pay', google_pay: 'Google Pay' }[p.wallet] || p.wallet} (${p.brand} •••• ${p.last4})`;
  if (p.method === 'paypay') return 'PayPay';
  if (p.method === 'card') return `${t('カード', 'Card')} ${p.brand} •••• ${p.last4}`;
  return p.method || '—';
}

async function act(id, action, msg) {
  busy = true;
  const btn = byId(action);
  if (btn) btn.innerHTML = '<span class="spinner"></span>';
  try {
    await post(`/api/orders/${id}/${action}`);
    if (msg) toast(msg);
    announce('order-updated', { id });
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    busy = false;
    refresh();
  }
}

function renderEvents(events) {
  byId('events').innerHTML = events.length
    ? events
        .map(
          (e) =>
            `<div class="event"><span class="mono">${fmtTime(e.at)}</span><b>${esc(e.type)}</b><span class="muted">${esc(e.orderId || e.object || '')}${e.account ? ` · ${esc(e.account)}` : ''}</span></div>`,
        )
        .join('')
    : `<div class="muted" style="font-size:12px">${t('まだイベントがありません。', 'No events yet.')} <code>npm run demo</code> ${t('で Stripe CLI から転送できます。', 'forwards them from the Stripe CLI.')}</div>`;
}

function renderPlus(p) {
  if (!p) return;
  const badge = p.active ? 'green' : p.status === 'incomplete' ? 'amber' : 'gray';
  const label = p.active
    ? t('有効', 'Active')
    : p.status === 'incomplete'
      ? t('支払い待ち', 'Awaiting payment')
      : p.status === 'canceled'
        ? t('解約済み', 'Canceled')
        : t('未加入', 'Not a member');
  const renews =
    p.active && p.renewsAt
      ? new Date(p.renewsAt * 1000).toLocaleDateString(t('ja-JP', 'en-US'), {
          month: 'short',
          day: 'numeric',
        })
      : null;
  byId('plus').innerHTML = `
    <div class="acct"><span><b>${t('デモの消費者', 'Demo customer')}</b><br><span class="muted" style="font-size:12px">${t(`月額 ${yen(p.price)} · ${yen(p.minSubtotal)} 以上で配送料 ¥0`, `${yen(p.price)}/month · ¥0 delivery over ${yen(p.minSubtotal)}`)}</span></span><span class="badge ${badge}">${label}</span></div>
    ${renews ? `<div class="acct"><span class="muted" style="font-size:12px">${t('次回の請求', 'Next invoice')}</span><b>${renews} · ${yen(p.price)}</b></div>` : ''}
    <div class="acct">
      <span class="links">${p.links.subscription ? `<a href="${p.links.subscription}" target="_blank" rel="noopener">${t('サブスクリプション', 'Subscription')} ↗</a>` : `<span class="muted" style="font-size:12px">${t('消費者アプリのバナーから加入できます', 'Join from the banner in the customer app')}</span>`}</span>
      ${p.active ? `<button class="btn ghost sm" id="plusCancel">${t('解約(デモ用)', 'End (demo reset)')}</button>` : ''}
    </div>`;
  const btn = byId('plusCancel');
  if (btn)
    btn.onclick = async () => {
      btn.innerHTML = '<span class="spinner"></span>';
      try {
        await post('/api/plus/cancel');
        announce('plus-updated');
      } catch (e) {
        toast(e.message, 'error');
      }
      refresh();
    };
}

function renderAccounts(accounts) {
  byId('accounts').innerHTML = ['restaurant', 'courier']
    .map(
      (
        r,
      ) => `<div class="acct"><span><b>${t(ROLE_LABEL[r])}</b><br><span class="mono muted">${esc(accounts[r] || t('未登録', 'Not set up'))}</span></span>
        ${
          accounts[r]
            ? `<a class="btn ghost sm" href="https://dashboard.stripe.com/test/connect/accounts/${esc(accounts[r])}" target="_blank" rel="noopener">${t('開く', 'Open')} ↗</a>`
            : `<a class="btn violet sm" href="/partner?role=${r}" target="_blank">${t('登録へ', 'Sign up')}</a>`
        }</div>`,
    )
    .join('');
}
