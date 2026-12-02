// ---------- Language (JA / EN) ----------
// One setting shared by every screen: stored in localStorage, so the stage page's
// toggle switches the framed apps too (the "storage" event fires in the other frames).
const LANG_KEY = 'foodnow.lang';
const langListeners = [];

function initialLang() {
  const q = new URLSearchParams(location.search).get('lang');
  if (q === 'ja' || q === 'en') return q;
  try {
    const v = localStorage.getItem(LANG_KEY);
    if (v === 'ja' || v === 'en') return v;
  } catch {
    // storage blocked
  }
  return 'en'; // the presentation is in English
}

export let lang = initialLang();
document.documentElement.lang = lang;

/** Pick the string for the current language: t({ ja: '…', en: '…' }) or t('…', '…'). */
export const t = (ja, en) =>
  typeof ja === 'object' ? (ja[lang] ?? ja.ja) : lang === 'en' ? en : ja;

export function setLang(l, { persist = true } = {}) {
  if (l !== 'ja' && l !== 'en') return;
  if (persist) {
    try {
      localStorage.setItem(LANG_KEY, l);
    } catch {
      // storage blocked
    }
  }
  if (l === lang) return;
  lang = l;
  document.documentElement.lang = l;
  applyLang();
  langListeners.forEach((fn) => fn(l));
}

export const onLang = (fn) => langListeners.push(fn);

window.addEventListener('storage', (e) => {
  if (e.key === LANG_KEY && e.newValue) setLang(e.newValue, { persist: false });
});

/** Static text: <span data-ja="…" data-en="…">. */
export function applyLang(root = document) {
  for (const el of root.querySelectorAll('[data-ja]')) {
    el.textContent = el.dataset[lang] ?? el.dataset.ja;
  }
  for (const el of root.querySelectorAll('[data-lang]')) {
    el.classList.toggle('on', el.dataset.lang === lang);
  }
}

/** A small JA | EN switch. Clicks are handled once, for the whole page. */
export const langToggle = (cls = '') =>
  `<span class="lang-toggle ${cls}" role="group" aria-label="Language"><button data-lang="ja" class="${lang === 'ja' ? 'on' : ''}">JA</button><button data-lang="en" class="${lang === 'en' ? 'on' : ''}">EN</button></span>`;

document.addEventListener('click', (e) => {
  const b = e.target.closest('.lang-toggle [data-lang]');
  if (b) setLang(b.dataset.lang);
});

// ---------- Logo ----------
/** FoodNow logo. Pass "dark" on navy backgrounds, and href to make it a home link. */
export const logo = (cls = '', href = '') =>
  (href
    ? `<a class="brand ${cls}" href="${href}" aria-label="FoodNow home">`
    : `<span class="brand ${cls}" role="img" aria-label="FoodNow">`) +
  `<svg viewBox="0 0 104 104" aria-hidden="true"><circle cx="52" cy="52" r="44" fill="none" stroke="currentColor" stroke-width="12"/><path d="M52 28V52H72" fill="none" stroke="#E4572E" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Food</span><span class="now">Now</span>` +
  (href ? '</a>' : '</span>');

// ---------- Formatting ----------
export const yen = (n) => `¥${Number(n || 0).toLocaleString('ja-JP')}`;
const locale = () => (lang === 'en' ? 'en-US' : 'ja-JP');
export const fmtDate = (unix) =>
  new Date(unix * 1000).toLocaleDateString(locale(), {
    month: lang === 'en' ? 'short' : 'long',
    day: 'numeric',
    weekday: 'short',
  });
/** Month and day only: "Dec 30" / "12月30日". */
export const fmtDay = (unix) =>
  new Date(unix * 1000).toLocaleDateString(locale(), { month: 'short', day: 'numeric' });
export const fmtTime = (ms) =>
  new Date(ms).toLocaleTimeString(locale(), {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
export const fmtDateTime = (unix) =>
  new Date(unix * 1000).toLocaleString(locale(), {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

/** Menu items and order lines carry both names from the server. */
export const itemName = (x) => (lang === 'en' && x.nameEn) || x.name;

// ---------- API ----------
export async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.body ? 'POST' : opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new Error((lang === 'en' && data.errorEn) || data.error || `HTTP ${res.status}`);
  return data;
}
export const post = (path, body = {}) => api(path, { body });

export function toast(msg, kind) {
  document.querySelectorAll('.toast').forEach((x) => x.remove());
  const el = document.createElement('div');
  el.className = `toast ${kind || ''}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

export const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

const STATUS_TEXT = {
  awaiting_payment: { ja: '支払い待ち', en: 'Awaiting payment', badge: 'gray' },
  paid: { ja: '支払い完了・調理中', en: 'Paid · preparing', badge: 'violet' },
  picked_up: { ja: '配達中', en: 'Out for delivery', badge: 'amber' },
  delivered: { ja: '配達完了・送金済み', en: 'Delivered · paid out', badge: 'green' },
  refunded: { ja: '返金済み', en: 'Refunded', badge: 'red' },
  canceled: { ja: 'キャンセル', en: 'Canceled', badge: 'gray' },
};
export const status = (s) => {
  const x = STATUS_TEXT[s];
  return x ? { label: t(x), badge: x.badge } : { label: s, badge: 'gray' };
};

/** Broadcast between the frames on the stage page so screens refresh together. */
const bc = 'BroadcastChannel' in window ? new BroadcastChannel('foodnow') : null;
export const announce = (type, data) => bc?.postMessage({ type, data });
export const onAnnounce = (fn) => bc?.addEventListener('message', (e) => fn(e.data));
