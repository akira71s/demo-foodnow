// Prices live on the server. The client only sends item IDs and quantities.
export const RESTAURANT = {
  name: 'Menya Sakura',
  area: 'Shibuya',
  eta: '25–35 min',
  rating: 4.7,
};

// The demo's one consumer.
export const CUSTOMER = {
  address: 'Jingumae 3-1, Shibuya',
  email: 'customer@example.com', // Checkout Sessions need the buyer's email
};

export const MENU = [
  {
    id: 'ramen',
    name: 'Shoyu Ramen',
    desc: 'Chicken and seafood double broth',
    price: 1000,
    emoji: '🍜',
  },
  {
    id: 'gyoza',
    name: 'Pan-fried Gyoza (6)',
    desc: 'Crispy skirt, house-made wrappers',
    price: 600,
    emoji: '🥟',
  },
  {
    id: 'karaage',
    name: 'Chicken Karaage',
    desc: 'Soy-marinated fried chicken',
    price: 400,
    emoji: '🍗',
  },
  {
    id: 'rice',
    name: 'Chashu Rice Bowl',
    desc: 'Seared pork and green onion',
    price: 450,
    emoji: '🍚',
  },
  {
    id: 'tea',
    name: 'Oolong Tea',
    desc: '500 ml',
    price: 180,
    emoji: '🥤',
  },
];

// The cart the demo opens with: ¥2,000 of food + ¥300 delivery = ¥2,300.
export const DEFAULT_CART = { ramen: 1, gyoza: 1, karaage: 1 };

export const DELIVERY_FEE = 300; // goes to the courier in full
export const COMMISSION_RATE = 0.25; // FoodNow's take of the food subtotal

// FoodNow+ delivery pass (Stripe Billing): ¥0 delivery on orders over the minimum.
export const PLUS = { price: 980, minSubtotal: 1500, lookupKey: 'foodnow_plus_monthly' };

/**
 * Price a cart and work out who gets what.
 * ¥2,300 order → restaurant ¥1,500, courier ¥300, FoodNow keeps ¥500.
 *
 * FoodNow+ members pay no delivery fee on orders over the minimum. The courier
 * still earns ¥300: FoodNow funds it from its commission, paid for by the monthly
 * pass. ¥2,000 order → restaurant ¥1,500, courier ¥300, FoodNow keeps ¥200.
 */
export function priceCart(cart, { plus = false } = {}) {
  const lines = [];
  for (const [id, qty] of Object.entries(cart || {})) {
    const item = MENU.find((m) => m.id === id);
    const q = Math.floor(Number(qty));
    if (!item || !(q > 0) || q > 20) continue;
    lines.push({
      id,
      name: item.name,
      qty: q,
      unit: item.price,
      amount: item.price * q,
    });
  }
  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  const freeDelivery = plus && subtotal >= PLUS.minSubtotal;
  const deliveryFee = freeDelivery ? 0 : DELIVERY_FEE;
  const total = subtotal + deliveryFee;
  const commission = Math.round(subtotal * COMMISSION_RATE);
  return {
    lines,
    subtotal,
    deliveryFee,
    listDeliveryFee: DELIVERY_FEE,
    plus: freeDelivery,
    total,
    split: {
      restaurant: subtotal - commission,
      courier: DELIVERY_FEE,
      platform: commission - (freeDelivery ? DELIVERY_FEE : 0),
    },
  };
}
