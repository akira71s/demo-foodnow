// Tiny JSON-file store so orders and connected-account IDs survive a restart.
// A real platform keeps this in its own database (the "order service" on slide 4b).
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve('data');
const FILE = path.join(DIR, 'store.json');

const empty = () => ({ orders: {}, accounts: {}, events: [], plus: {} });

let state = empty();
try {
  state = { ...empty(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
} catch {
  // first run
}

function save() {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(state, null, 2));
}

export const store = {
  getOrder: (id) => state.orders[id],
  listOrders: () => Object.values(state.orders).sort((a, b) => b.createdAt - a.createdAt),
  putOrder(order) {
    state.orders[order.id] = order;
    save();
    return order;
  },
  updateOrder(id, patch) {
    const o = state.orders[id];
    if (!o) return undefined;
    Object.assign(o, patch, { updatedAt: Date.now() });
    save();
    return o;
  },
  getAccount: (role) => state.accounts[role],
  setAccount(role, id) {
    state.accounts[role] = id;
    save();
  },
  logEvent(evt) {
    state.events.unshift({ at: Date.now(), ...evt });
    state.events = state.events.slice(0, 50);
    save();
  },
  events: () => state.events,
  // FoodNow+ membership of the demo's one consumer: { customerId, subscriptionId, status }.
  getPlus: () => state.plus || {},
  setPlus(patch) {
    state.plus = { ...(state.plus || {}), ...patch };
    save();
    return state.plus;
  },
  reset() {
    const { accounts, plus } = state;
    state = { ...empty(), accounts, plus };
    save();
  },
};
