import {
  api,
  post,
  yen,
  toast,
  esc,
  fmtDate,
  fmtDateTime,
  onAnnounce,
  announce,
  t,
  onLang,
  langToggle,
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
    title: { ja: restaurant.name, en: restaurant.nameEn },
    app: 'Restaurant',
    balanceLabel: { ja: 'FoodNowからの売上', en: 'Sales from FoodNow' },
    itemLabel: { ja: '売上', en: 'sales' },
    arrived: { ja: '売上が入りました', en: 'New sales received' },
    icon: '🏮',
    onboardTitle: { ja: 'FoodNowで販売を始める', en: 'Start selling on FoodNow' },
    onboardPoints: [
      {
        ja: '事業者情報と本人確認はStripeの画面で入力',
        en: 'Business details and ID checks happen on Stripe',
      },
      { ja: '売上は配達完了ごとに残高へ', en: 'Sales reach your balance after each delivery' },
      {
        ja: '入金スケジュールに沿って銀行口座へ',
        en: 'Paid out to your bank on your payout schedule',
      },
    ],
  },
  courier: {
    title: { ja: '配達パートナー', en: 'Delivery partner' },
    app: 'Courier',
    balanceLabel: { ja: '配達の報酬', en: 'Delivery earnings' },
    itemLabel: { ja: '配達報酬', en: 'earnings' },
    arrived: { ja: '配達報酬が入りました', en: 'New earnings received' },
    icon: '🛵',
    onboardTitle: { ja: '配達パートナーとして登録', en: 'Sign up as a delivery partner' },
    onboardPoints: [
      {
        ja: '本人確認と口座登録はStripeの画面で数分',
        en: 'ID check and bank details on Stripe in minutes',
      },
      { ja: '報酬は配達完了ごとに残高へ', en: 'Earnings reach your balance after each delivery' },
      {
        ja: '入金スケジュールに沿って銀行口座へ',
        en: 'Paid out to your bank on your payout schedule',
      },
    ],
  },
}[role];

const SIGN_UP = { ja: 'Stripeで登録する', en: 'Sign up with Stripe' };

let last = null;
let timer = null;
let busy = false; // true while a courier action is in flight; pauses the refresh

render();
timer = setInterval(load, 4000);
onAnnounce((m) => m.type === 'order-updated' && load());
onLang(() => render(last));
load();

if (params.get('onboarding') === 'done')
  toast(t('登録情報を受け付けました', 'Thanks, your details were submitted'));

function shell(inner) {
  root.innerHTML = `
    <div class="top">
      <div class="row"><span style="display:inline-flex;align-items:center;gap:8px">${logo('dark', `/partner?role=${role}`)}<span style="font-weight:600;opacity:.7;font-size:13px">${COPY.app}</span></span>${langToggle('dark')}</div>
      <div class="who" style="margin-top:6px">${COPY.icon} ${esc(t(COPY.title))}</div>
      <nav class="tabs"><a href="?role=restaurant" class="${role === 'restaurant' ? 'on' : ''}">${t('レストラン', 'Restaurant')}</a><a href="?role=courier" class="${role === 'courier' ? 'on' : ''}">${t('配達員', 'Courier')}</a></nav>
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
      toast(t(COPY.arrived));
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
      <h2>${esc(t(COPY.onboardTitle))}</h2>
      <ul>${COPY.onboardPoints.map((p) => `<li>${esc(t(p))}</li>`).join('')}</ul>
      <button class="btn violet block" id="onboard">${t(SIGN_UP)}</button>
      <p class="muted" style="font-size:12px;margin:0">${t('テスト環境では、Stripeの画面で「テスト用データを使用」を選べます。', 'In test mode you can choose to use test data on the Stripe page.')}${embedded ? t('登録画面は新しいタブで開きます。', ' Sign-up opens in a new tab.') : ''}</p>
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
  const days = s.delay_days
    ? t(`(${s.delay_days}日後に利用可能)`, `(available after ${s.delay_days} days)`)
    : '';
  if (s.interval === 'daily') return `${t('毎日入金', 'Daily payouts')} ${days}`;
  if (s.interval === 'weekly') {
    const a = s.weekly_anchor || '';
    const w =
      {
        monday: '月',
        tuesday: '火',
        wednesday: '水',
        thursday: '木',
        friday: '金',
        saturday: '土',
        sunday: '日',
      }[a] || '';
    const en = a ? a[0].toUpperCase() + a.slice(1) : '';
    return `${t(`毎週${w}曜日に入金`, `Weekly payouts on ${en}`)} ${days}`;
  }
  if (s.interval === 'monthly')
    return `${t(`毎月${s.monthly_anchor}日に入金`, `Monthly payouts on day ${s.monthly_anchor}`)} ${days}`;
  return t('手動入金', 'Manual payouts');
}

function renderHome(d) {
  const ready = d.transfersCapability === 'active';
  const total = d.balance.pending + d.balance.available;
  const next = d.upcomingPayout
    ? {
        date: d.upcomingPayout.arrivalDate,
        amount: d.upcomingPayout.amount,
        note: t('入金処理中', 'Payout in progress'),
      }
    : d.nextAvailableOn
      ? {
          date: d.nextAvailableOn,
          amount: d.balance.pending,
          note: t('残高が利用可能になる日', 'Funds become available'),
        }
      : null;
  const nd = next && new Date(next.date * 1000);
  const month = nd && t(`${nd.getMonth() + 1}月`, nd.toLocaleString('en-US', { month: 'short' }));

  shell(`
    ${role === 'courier' ? jobCard(d.job) : ''}
    ${
      ready
        ? ''
        : `<div class="card" style="border-left:4px solid var(--amber)">
            <b>${t('登録を完了してください', 'Finish signing up')}</b>
            <p class="muted" style="margin:4px 0 10px;font-size:13px">${t(
              '送金を受け取るには、Stripeでの本人確認が必要です。',
              'Stripe needs to verify your details before you can receive transfers.',
            )}</p>
            <button class="btn violet sm" id="onboard">${t('登録を続ける', 'Continue sign-up')}</button>
          </div>`
    }
    <div class="card bal">
      <div class="k">${esc(t(COPY.balanceLabel))}</div>
      <div class="v">${yen(total)}</div>
      <div class="split">
        <div><small>${t('入金待ち', 'Pending')}</small><b>${yen(d.balance.pending)}</b></div>
        <div><small>${t('入金可能', 'Available')}</small><b>${yen(d.balance.available)}</b></div>
      </div>
    </div>

    <p class="section-t">${t('次回の入金', 'Next payout')}</p>
    <div class="card payout">
      ${
        nd
          ? `<div class="cal"><small>${month}</small><b>${nd.getDate()}</b></div>
             <div class="grow" style="flex:1"><b>${fmtDate(next.date)}</b><div class="muted" style="font-size:12px">${esc(next.note)} · ${esc(scheduleText(d.schedule))}</div></div>
             <div class="amt">${yen(next.amount)}</div>`
          : `<div class="cal"><small>—</small><b>·</b></div><div style="flex:1"><b>${t('予定なし', 'Nothing scheduled')}</b><div class="muted" style="font-size:12px">${esc(scheduleText(d.schedule))}</div></div>`
      }
    </div>

    <p class="section-t">${t(`最近の${COPY.itemLabel.ja}`, `Recent ${COPY.itemLabel.en}`)}</p>
    <div class="card list">
      ${
        d.transfers.length
          ? d.transfers
              .map(
                (x) => `<div class="list-item">
                  <div style="font-size:22px">${COPY.icon}</div>
                  <div class="grow"><div class="t">${t('注文', 'Order')} ${esc(x.orderId || '')}</div><div class="s">${fmtDateTime(x.created)} · ${esc(x.id)}</div></div>
                  <div class="amt plus">+${yen(x.amount)}</div></div>`,
              )
              .join('')
          : `<p class="muted" style="margin:6px 0;font-size:13px">${t('まだありません。配達が完了すると、ここに表示されます。', 'Nothing yet. Transfers show up here after each delivery.')}</p>`
      }
    </div>

    <p class="section-t">${t('アカウント', 'Account')}</p>
    <div class="card" style="display:flex;flex-direction:column;gap:12px">
      <div class="status-grid">
        <div><span class="muted">${t('送金の受け取り', 'Receiving transfers')}</span><span class="badge ${ready ? 'green' : 'amber'}">${ready ? t('有効', 'Active') : t('確認中', 'Pending')}</span></div>
        <div><span class="muted">${t('銀行への入金', 'Bank payouts')}</span><span class="badge ${d.payoutsEnabled ? 'green' : 'amber'}">${d.payoutsEnabled ? t('有効', 'Active') : t('確認中', 'Pending')}</span></div>
      </div>
      <div class="mono muted">${esc(d.accountId)}</div>
      <button class="btn ghost block sm" id="dash" ${d.detailsSubmitted ? '' : 'disabled'}>${t('Stripe Express ダッシュボードを開く', 'Open Stripe Express dashboard')}</button>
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
      <div class="job-k">${t('配達リクエスト', 'Delivery job')}</div>
      <p class="muted" style="margin:6px 0 0;font-size:13px">${t('待機中です。注文が入るとここに表示されます。', 'Waiting for orders. New jobs show up here.')}</p>
    </div>`;
  }
  const items = o.lines.reduce((s, l) => s + l.qty, 0);
  const picked = o.status === 'picked_up';
  return `<div class="card job">
    <div class="row"><span class="job-k">${picked ? t('配達中', 'On the way') : t('新しい配達', 'New delivery')}</span><span class="job-earn">+${yen(o.split.courier)}</span></div>
    <div class="job-route">
      <div class="stop"><span class="pin-dot">🏮</span><div><b>${esc(t(restaurant.name, restaurant.nameEn))}</b><div class="muted">${esc(t(`${restaurant.area} · 受け取り`, `${restaurant.areaEn} · pick up`))}</div></div></div>
      <div class="stop"><span class="pin-dot">🏠</span><div><b>${esc(t(customer.address, customer.addressEn))}</b><div class="muted">${t('お届け先', 'Drop off')}</div></div></div>
    </div>
    <div class="muted" style="font-size:12px;margin:10px 0 12px">${esc(o.id)} · ${t(`${items}点`, `${items} items`)}</div>
    <button class="btn block ${picked ? 'orange' : ''}" id="jobAction" data-id="${esc(o.id)}" data-action="${picked ? 'deliver' : 'pickup'}">
      ${picked ? `✅ ${t('お届け完了', 'Mark as delivered')}` : `🛵 ${t('受け取り済み', 'Picked up')}`}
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
    if (action === 'pickup') toast(t('受け取りを記録しました', 'Pickup recorded'));
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    busy = false;
    lastActionAt = Date.now();
    load(); // a delivered job raises the balance, which shows its own toast
  }
}

window.addEventListener('beforeunload', () => clearInterval(timer));
