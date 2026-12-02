import {
  api,
  post,
  yen,
  toast,
  esc,
  fmtDate,
  fmtDateTime,
  fmtMonth,
  onAnnounce,
  announce,
  logo,
} from './common.js';

const params = new URLSearchParams(location.search);
const role = params.get('role') === 'courier' ? 'courier' : 'restaurant';
const embedded = window.self !== window.top;
const root = document.getElementById('root');
// Names and addresses live on the server, next to the menu.
const { restaurant, customer } = await api('/api/menu');

const COPY = {
  restaurant: {
    title: restaurant.name,
    app: 'Restaurant',
    icon: '🏮',
    balanceLabel: 'Sales from FoodNow',
    recent: 'Recent sales',
    arrived: 'New sales received',
    onboardTitle: 'Start selling on FoodNow',
    onboardPoints: [
      'Business details and ID checks happen on Stripe',
      'Sales reach your balance after each delivery',
      'Paid out to your bank on your payout schedule',
    ],
  },
  courier: {
    title: 'Delivery partner',
    app: 'Courier',
    icon: '🛵',
    balanceLabel: 'Delivery earnings',
    recent: 'Recent earnings',
    arrived: 'New earnings received',
    onboardTitle: 'Sign up as a delivery partner',
    onboardPoints: [
      'ID check and bank details on Stripe in minutes',
      'Earnings reach your balance after each delivery',
      'Paid out to your bank on your payout schedule',
    ],
  },
}[role];

let last = null;
let timer = null;
let busy = false; // true while a courier action is in flight; pauses the refresh

render();
// Each load reads the balance, payouts and transfers from Stripe. Other screens
// in this browser announce order changes (below), so this is only the fallback.
timer = setInterval(load, 10000);
onAnnounce((m) => m.type === 'order-updated' && load());
load();

if (params.get('onboarding') === 'done') toast('Thanks, your details were submitted');

function shell(inner) {
  root.innerHTML = `
    <div class="top">
      <div class="row"><span style="display:inline-flex;align-items:center;gap:8px">${logo('dark', `/partner?role=${role}`)}<span style="font-weight:600;opacity:.7;font-size:13px">${COPY.app}</span></span></div>
      <div class="who" style="margin-top:6px">${COPY.icon} ${esc(COPY.title)}</div>
      <nav class="tabs"><a href="?role=restaurant" class="${role === 'restaurant' ? 'on' : ''}">Restaurant</a><a href="?role=courier" class="${role === 'courier' ? 'on' : ''}">Courier</a></nav>
    </div>
    <main class="screen"><div class="content lift">${inner}</div></main>`;
}

function render(d) {
  if (!d)
    return shell(
      '<div class="card" style="display:grid;place-items:center;padding:40px"><span class="spinner"></span></div>',
    );
  if (d.error)
    return shell(`<div class="card"><p style="color:var(--red)">${esc(d.error)}</p></div>`);
  if (!d.connected) return renderOnboarding();
  renderHome(d);
}

async function load() {
  if (busy) return;
  try {
    const [d, orders] = await Promise.all([
      api(`/api/connect/${role}`),
      role === 'courier' ? api('/api/orders') : Promise.resolve([]),
    ]);
    // The courier's current job: the newest paid order not yet delivered.
    d.job = orders.find((o) => ['paid', 'picked_up'].includes(o.status)) || null;
    const sum = (x) => (x?.balance ? x.balance.pending + x.balance.available : 0);
    const grew = last?.connected && sum(d) > sum(last);
    last = d;
    render(d);
    if (grew) {
      root.querySelector('.bal')?.classList.add('flash');
      toast(COPY.arrived);
    }
  } catch (e) {
    last = { error: e.message };
    render(last);
  }
}

function renderOnboarding() {
  shell(`
    <div class="card onb">
      <div class="big">${COPY.icon}</div>
      <h2>${esc(COPY.onboardTitle)}</h2>
      <ul>${COPY.onboardPoints.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
      <button class="btn violet block" id="onboard">Sign up with Stripe</button>
      <p class="muted" style="font-size:12px;margin:0">In test mode you can choose to use test data on the Stripe page.${embedded ? ` Sign-up opens in a new tab.` : ''}</p>
    </div>`);
  root.querySelector('#onboard').onclick = startOnboarding;
}

async function startOnboarding() {
  const b = root.querySelector('#onboard');
  const label = b?.textContent;
  if (b) b.innerHTML = '<span class="spinner"></span>';
  try {
    const { url } = await post(`/api/connect/${role}/onboard`);
    // Stripe-hosted onboarding can't load inside a frame.
    if (embedded) {
      window.open(url, '_blank');
      if (b) b.textContent = label;
      load();
    } else location.href = url;
  } catch (e) {
    toast(e.message, 'error');
    if (b) b.textContent = label;
  }
}

function scheduleText(s) {
  if (!s) return '';
  const days = s.delay_days ? `(available after ${s.delay_days} days)` : '';
  if (s.interval === 'daily') return `Daily payouts ${days}`;
  if (s.interval === 'weekly') {
    const a = s.weekly_anchor || ''; // "monday" … "sunday"
    return `Weekly payouts on ${a ? a[0].toUpperCase() + a.slice(1) : ''} ${days}`;
  }
  if (s.interval === 'monthly') return `Monthly payouts on day ${s.monthly_anchor} ${days}`;
  return 'Manual payouts';
}

function renderHome(d) {
  const ready = d.transfersCapability === 'active';
  const total = d.balance.pending + d.balance.available;
  const next = d.upcomingPayout
    ? {
        date: d.upcomingPayout.arrivalDate,
        amount: d.upcomingPayout.amount,
        note: 'Payout in progress',
      }
    : d.nextAvailableOn
      ? {
          date: d.nextAvailableOn,
          amount: d.balance.pending,
          note: 'Funds become available',
        }
      : null;
  const nd = next && new Date(next.date * 1000);

  shell(`
    ${role === 'courier' ? jobCard(d.job) : ''}
    ${
      ready
        ? ''
        : `<div class="card" style="border-left:4px solid var(--amber)">
            <b>Finish signing up</b>
            <p class="muted" style="margin:4px 0 10px;font-size:13px">Stripe needs to verify your details before you can receive transfers.</p>
            <button class="btn violet sm" id="onboard">Continue sign-up</button>
          </div>`
    }
    <div class="card bal">
      <div class="k">${esc(COPY.balanceLabel)}</div>
      <div class="v">${yen(total)}</div>
      <div class="split">
        <div><small>Pending</small><b>${yen(d.balance.pending)}</b></div>
        <div><small>Available</small><b>${yen(d.balance.available)}</b></div>
      </div>
    </div>

    <p class="section-t">Next payout</p>
    <div class="card payout">
      ${
        nd
          ? `<div class="cal"><small>${fmtMonth(next.date)}</small><b>${nd.getDate()}</b></div>
             <div class="grow" style="flex:1"><b>${fmtDate(next.date)}</b><div class="muted" style="font-size:12px">${esc(next.note)} · ${esc(scheduleText(d.schedule))}</div></div>
             <div class="amt">${yen(next.amount)}</div>`
          : `<div class="cal"><small>—</small><b>·</b></div><div style="flex:1"><b>Nothing scheduled</b><div class="muted" style="font-size:12px">${esc(scheduleText(d.schedule))}</div></div>`
      }
    </div>

    <p class="section-t">${COPY.recent}</p>
    <div class="card list">
      ${
        d.transfers.length
          ? d.transfers
              .map(
                (x) => `<div class="list-item">
                  <div style="font-size:22px">${COPY.icon}</div>
                  <div class="grow"><div class="t">Order ${esc(x.orderId || '')}</div><div class="s">${fmtDateTime(x.created)} · ${esc(x.id)}</div></div>
                  <div class="amt plus">+${yen(x.amount)}</div></div>`,
              )
              .join('')
          : `<p class="muted" style="margin:6px 0;font-size:13px">Nothing yet. Transfers show up here after each delivery.</p>`
      }
    </div>

    <p class="section-t">Account</p>
    <div class="card" style="display:flex;flex-direction:column;gap:12px">
      <div class="status-grid">
        <div><span class="muted">Receiving transfers</span><span class="badge ${ready ? 'green' : 'amber'}">${ready ? 'Active' : 'Pending'}</span></div>
        <div><span class="muted">Bank payouts</span><span class="badge ${d.payoutsEnabled ? 'green' : 'amber'}">${d.payoutsEnabled ? 'Active' : 'Pending'}</span></div>
      </div>
      <div class="mono muted">${esc(d.accountId)}</div>
      <button class="btn ghost block sm" id="dash" ${d.detailsSubmitted ? '' : 'disabled'}>Open Stripe Express dashboard</button>
    </div>`);

  root.querySelector('#onboard')?.addEventListener('click', startOnboarding);
  root.querySelector('#jobAction')?.addEventListener('click', (e) => jobAction(e.currentTarget));
  root.querySelector('#dash')?.addEventListener('click', async () => {
    try {
      const { url } = await post(`/api/connect/${role}/dashboard`);
      window.open(url, '_blank');
    } catch (e) {
      toast(e.message, 'error');
    }
  });
}

// ---------- Courier: the current delivery ----------
// "Picked up" and "Delivered" are pressed here, as a real courier would.
// Delivered tells the platform to send the two transfers (restaurant + courier).
function jobCard(o) {
  if (!o) {
    return `<div class="card job idle">
      <div class="job-k">Delivery job</div>
      <p class="muted" style="margin:6px 0 0;font-size:13px">Waiting for orders. New jobs show up here.</p>
    </div>`;
  }
  const items = o.lines.reduce((s, l) => s + l.qty, 0);
  const picked = o.status === 'picked_up';
  return `<div class="card job">
    <div class="row"><span class="job-k">${picked ? 'On the way' : 'New delivery'}</span><span class="job-earn">+${yen(o.split.courier)}</span></div>
    <div class="job-route">
      <div class="stop"><span class="pin-dot">🏮</span><div><b>${esc(restaurant.name)}</b><div class="muted">${esc(`${restaurant.area} · pick up`)}</div></div></div>
      <div class="stop"><span class="pin-dot">🏠</span><div><b>${esc(customer.address)}</b><div class="muted">Drop off</div></div></div>
    </div>
    <div class="muted" style="font-size:12px;margin:10px 0 12px">${esc(o.id)} · ${items} items</div>
    <button class="btn block ${picked ? 'orange' : ''}" id="jobAction" data-id="${esc(o.id)}" data-action="${picked ? 'deliver' : 'pickup'}">
      ${picked ? `✅ Mark as delivered` : `🛵 Picked up`}
    </button>
  </div>`;
}

// After a step, the button changes in place; ignore taps for a moment so a
// double-tap on "Picked up" can't also hit "Mark as delivered".
let lastActionAt = 0;

async function jobAction(btn) {
  const { id, action } = btn.dataset;
  if (busy || Date.now() - lastActionAt < 1500) return;
  busy = true;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>';
  try {
    await post(`/api/orders/${id}/${action}`);
    announce('order-updated', { id });
    if (action === 'pickup') toast('Pickup recorded');
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    busy = false;
    lastActionAt = Date.now();
    load(); // a delivered job raises the balance, which shows its own toast
  }
}

window.addEventListener('beforeunload', () => clearInterval(timer));
