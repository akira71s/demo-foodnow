// ---------- Logo ----------
/** FoodNow logo. Pass "dark" on navy backgrounds, and href to make it a home link. */
export const logo = (cls = '', href = '') =>
  (href
    ? `<a class="brand ${cls}" href="${href}" aria-label="FoodNow home">`
    : `<span class="brand ${cls}" role="img" aria-label="FoodNow">`) +
  `<svg viewBox="0 0 104 104" aria-hidden="true"><circle cx="52" cy="52" r="44" fill="none" stroke="currentColor" stroke-width="12"/><path d="M52 28V52H72" fill="none" stroke="#E4572E" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Food</span><span class="now">Now</span>` +
  (href ? '</a>' : '</span>');

// ---------- Formatting ----------
export const yen = (n) => `¥${Number(n || 0).toLocaleString('en-US')}`;
export const fmtDate = (unix) =>
  new Date(unix * 1000).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    weekday: 'short',
  });
/** Month only: "Dec". */
export const fmtMonth = (unix) =>
  new Date(unix * 1000).toLocaleDateString('en-US', { month: 'short' });
/** Month and day only: "Dec 30". */
export const fmtDay = (unix) =>
  new Date(unix * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
export const fmtTime = (ms) =>
  new Date(ms).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
export const fmtDateTime = (unix) =>
  new Date(unix * 1000).toLocaleString('en-US', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

// ---------- API ----------
export async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.body ? 'POST' : opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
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

// Order status → [label, badge colour].
const STATUS = {
  awaiting_payment: ['Awaiting payment', 'gray'],
  paid: ['Paid · preparing', 'violet'],
  picked_up: ['Out for delivery', 'amber'],
  delivered: ['Delivered · paid out', 'green'],
  refunded: ['Refunded', 'red'],
  canceled: ['Canceled', 'gray'],
};
export const status = (s) => {
  const [label, badge] = STATUS[s] || [];
  return { label: label || s, badge: badge || 'gray' };
};

/** Broadcast between the frames on the stage page so screens refresh together. */
const bc = 'BroadcastChannel' in window ? new BroadcastChannel('foodnow') : null;
export const announce = (type, data) => bc?.postMessage({ type, data });
export const onAnnounce = (fn) => bc?.addEventListener('message', (e) => fn(e.data));
