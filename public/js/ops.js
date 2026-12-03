import {
  api,
  post,
  yen,
  toast,
  esc,
  fmtTime,
  fmtDay,
  status,
  announce,
  onAnnounce,
} from './common.js';

// Shorthand for the many lookups by element id on this page.
const byId = (id) => document.getElementById(id);
let orders = [];
let selected = null;
let last = { cfg: null, events: [], plus: null };
const paymentCache = {};
let busy = false;
let shown = ''; // the data the page last drew

const ROLE_LABEL = { restaurant: 'Restaurant', courier: 'Courier' };

refresh();
setInterval(refresh, 3000);
onAnnounce((m) => {
  if (m.type === 'order') selected = m.data.id;
  refresh();
});

byId('reset').onclick = async () => {
  if (!confirm('Clear the demo order list? (Data in Stripe stays.)')) return;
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
    // Drawing replaces the page's HTML, which drops text selection and scroll
    // position. Skip it when nothing changed.
    const data = JSON.stringify([cfg, list, events, plus, selected]);
    if (data === shown) return;
    shown = data;
    renderAll();
  } catch (e) {
    console.error(e);
  }
}

function renderAll() {
  if (!last.cfg) return;
  byId('wh').textContent = last.cfg.webhook
    ? 'Webhook signature check on'
    : 'No webhook (confirming via API)';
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
            <span class="meta">${fmtTime(o.createdAt)} · ${o.lines.map((l) => `${esc(l.name)}×${l.qty}`).join(', ')}</span>
            <span><span class="badge ${st.badge}">${esc(st.label)}</span></span>
          </button>`;
        })
        .join('')
    : `<div class="empty">No orders yet</div>`;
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
      `<div class="empty">Orders from the customer app show up here.</div>`;
    return;
  }
  const s = o.split;
  const st = status(o.status);
  const sent = Object.fromEntries((o.links.transfers || []).map((x) => [x.role, x]));
  const pct = (n) => `${((n / o.total) * 100).toFixed(1)}%`;
  const rate = `${Math.round(last.cfg.commissionRate * 100)}%`;
  const isPaid = ['paid', 'picked_up', 'delivered', 'refunded'].includes(o.status);
  const pay = isPaid ? paymentCache[o.id] : null;

  byId('detail').innerHTML = `
    <h2><span>${esc(o.id)}${o.plus ? ' <span class="badge orange">FoodNow+</span>' : ''}</span><span class="badge ${st.badge}">${esc(st.label)}</span></h2>
    <div class="flow">
      <div class="node"><small>Customer pays</small><b>${yen(o.total)}</b></div>
      <span class="arrow">→</span>
      <div class="node hub"><small>FoodNow on Stripe</small><b>Payments · Radar · Connect</b></div>
      <span class="arrow">→</span>
      <div class="outs">
        ${['restaurant', 'courier']
          .map(
            (r) =>
              `<div class="out ${sent[r] ? 'sent' : ''}"><span>${ROLE_LABEL[r]}${sent[r] ? ` <span class="tick">✓ Transferred</span>` : ''}</span><b>${yen(s[r])}</b></div>`,
          )
          .join('')}
        <div class="out keep"><span>FoodNow keeps</span><b>${yen(s.platform)}</b></div>
      </div>
    </div>
    <div class="bar"><span style="width:${pct(s.restaurant)}"></span><span style="width:${pct(s.courier)}"></span><span style="width:${pct(s.platform)}"></span></div>
    <div class="legend">
      <span><i style="background:var(--navy)"></i>Restaurant (food ${yen(o.subtotal)} − ${rate} commission)</span>
      <span><i style="background:var(--amber)"></i>${o.plus ? 'Courier (funded by FoodNow · FoodNow+)' : 'Courier (delivery fee)'}</span>
      <span><i style="background:var(--orange)"></i>FoodNow</span>
    </div>

    <p class="muted" style="font-size:12px;margin:14px 0 0">The courier app's "Mark as delivered" creates the 2 transfers. The buttons below are manual overrides.</p>
    <div class="actions" style="margin-top:8px">
      <button class="btn sm ghost" id="pickup" ${o.status === 'paid' ? '' : 'disabled'}>🛵 Picked up</button>
      <button class="btn sm ghost" id="deliver" ${['paid', 'picked_up'].includes(o.status) ? '' : 'disabled'}>✅ Delivered → 2 transfers</button>
      <button class="btn sm ghost" id="cancel" ${['awaiting_payment', 'paid', 'picked_up'].includes(o.status) ? '' : 'disabled'}>Cancel (refund)</button>
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;margin-top:18px">
      <dl class="kv">
        <dt>Payment method</dt><dd>${pay ? esc(methodText(pay)) : isPaid ? '…' : '—'}</dd>
        <dt>Radar risk</dt><dd>${pay?.radar ? `<span class="badge ${pay.radar.riskLevel === 'normal' ? 'green' : 'amber'}">${esc(pay.radar.riskLevel)}</span>${pay.radar.riskScore != null ? ` ${pay.radar.riskScore}` : ''}` : '—'}</dd>
        <dt>Card network</dt><dd>${pay ? esc(networkText(pay)) : '—'}</dd>
        <dt>Network token</dt><dd>${pay?.networkToken == null ? '—' : pay.networkToken ? 'Used' : 'Not used'}</dd>
        <dt>Checks</dt><dd>${pay ? esc(checksText(pay)) : '—'}</dd>
        <dt>Attempts</dt><dd>${pay?.attempts?.length ? attemptsHtml(pay.attempts) : '—'}</dd>
        <dt>Stripe fee</dt><dd>${pay?.stripeFee != null ? yen(pay.stripeFee) : '—'}</dd>
        <dt>FoodNow net</dt><dd>${pay?.stripeFee != null ? yen(s.platform - pay.stripeFee) : '—'}</dd>
        <dt>Confirmed by</dt><dd>${o.paidVia === 'webhook' ? 'Webhook' : o.paidVia === 'api' ? 'API read' : '—'}</dd>
      </dl>
      <div class="links">
        <div class="muted" style="font-size:12px;margin-bottom:6px">Stripe Dashboard</div>
        ${o.links.payment ? `<a href="${o.links.payment}" target="_blank" rel="noopener">Payment ↗</a>` : ''}
        ${(o.links.transfers || []).map((x) => `<a href="${x.url}" target="_blank" rel="noopener">Transfer (${ROLE_LABEL[x.role]}) ↗</a>`).join('')}
        <div class="mono muted" style="margin-top:8px">transfer_group: ${esc(o.id)}</div>
      </div>
    </div>`;

  byId('pickup').onclick = () => act(o.id, 'pickup');
  byId('deliver').onclick = () => act(o.id, 'deliver', 'Created 2 transfers');
  byId('cancel').onclick = () => act(o.id, 'cancel', 'Refunded');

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
  if (p.method === 'link') return 'Link';
  if (p.method === 'card') return `Card ${p.brand} •••• ${p.last4}`;
  return p.method || '—';
}

/** How the card network answered: "Approved by Visa". */
function networkText(p) {
  const by = p.network ? ` by ${p.network[0].toUpperCase()}${p.network.slice(1)}` : '';
  return (
    {
      approved_by_network: `Approved${by}`,
      declined_by_network: `Declined${by}`,
      not_sent_to_network: 'Blocked before the network',
      reversed_after_approval: 'Reversed after approval',
    }[p.networkStatus] || '—'
  );
}

/** Security code and 3D Secure results, where the method has them. */
function checksText(p) {
  const parts = [];
  if (p.cvc) parts.push(`CVC ${p.cvc}`);
  if (p.threeDS) parts.push(`3DS ${p.threeDS}`);
  return parts.join(' · ') || '—';
}

/** One line per try on the order, oldest first: "✗ •••• 0002 card_declined". */
function attemptsHtml(list) {
  return list
    .map((a) => {
      const ok = a.status === 'succeeded';
      const what = a.last4 ? `•••• ${a.last4}` : a.method === 'link' ? 'Link' : a.method;
      return `<div><span class="badge ${ok ? 'green' : 'red'}">${ok ? '✓' : '✗'}</span> ${esc(what)}${a.reason && !ok ? ` <span class="muted">${esc(a.reason)}</span>` : ''}</div>`;
    })
    .join('');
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
    : `<div class="muted" style="font-size:12px">No events yet. <code>npm run demo</code> forwards them from the Stripe CLI.</div>`;
}

function renderPlus(p) {
  if (!p) return;
  const badge = p.active ? 'green' : p.status === 'incomplete' ? 'amber' : 'gray';
  const label = p.active
    ? 'Active'
    : p.status === 'incomplete'
      ? 'Awaiting payment'
      : p.status === 'canceled'
        ? 'Canceled'
        : 'Not a member';
  const renews = p.active && p.renewsAt ? fmtDay(p.renewsAt) : null;
  byId('plus').innerHTML = `
    <div class="acct"><span><b>Demo customer</b><br><span class="muted" style="font-size:12px">${yen(p.price)}/month · ¥0 delivery over ${yen(p.minSubtotal)}</span></span><span class="badge ${badge}">${label}</span></div>
    ${renews ? `<div class="acct"><span class="muted" style="font-size:12px">Next invoice</span><b>${renews} · ${yen(p.price)}</b></div>` : ''}
    <div class="acct">
      <span class="links">${p.subscriptionUrl ? `<a href="${p.subscriptionUrl}" target="_blank" rel="noopener">Subscription ↗</a>` : `<span class="muted" style="font-size:12px">Join from the banner in the customer app</span>`}</span>
      ${p.active ? `<button class="btn ghost sm" id="plusCancel">End (demo reset)</button>` : ''}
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
      ) => `<div class="acct"><span><b>${ROLE_LABEL[r]}</b><br><span class="mono muted">${esc(accounts[r]?.id || 'Not set up')}</span></span>
        ${
          accounts[r]
            ? `<a class="btn ghost sm" href="${esc(accounts[r].url)}" target="_blank" rel="noopener">Open ↗</a>`
            : `<a class="btn violet sm" href="/partner?role=${r}" target="_blank">Sign up</a>`
        }</div>`,
    )
    .join('');
}
