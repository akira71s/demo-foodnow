// One command for the whole demo: `npm run demo`.
// Starts the Stripe CLI webhook forwarder, takes its signing secret, then starts
// the server in this process. Ctrl+C stops both.
// Without the Stripe CLI the server still runs; payments are then confirmed by
// reading the Checkout Session instead of by webhook.
import { spawn, spawnSync } from 'node:child_process';

const PORT = process.env.PORT || 4242;
const KEY = process.env.STRIPE_SECRET_KEY;

// Events the server handles or shows in the ops console's webhook log.
const EVENTS = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'payment_intent.succeeded',
  'charge.refunded',
  'transfer.created',
  'account.updated',
  'invoice.paid',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
];

function startForwarder() {
  if (!KEY) return null; // the server prints the missing-key message
  const secret = spawnSync('stripe', ['listen', '--api-key', KEY, '--print-secret'], {
    encoding: 'utf8',
  });
  const whsec = (secret.stdout || '').trim();
  if (secret.error || !whsec.startsWith('whsec_')) {
    console.warn(
      '[webhook] Stripe CLI not available. Running without webhooks (payments confirm via API read).',
    );
    return null;
  }
  process.env.STRIPE_WEBHOOK_SECRET = whsec; // matches the forwarder below; no need to edit .env

  const url = `localhost:${PORT}/webhook`;
  const child = spawn(
    'stripe',
    [
      'listen',
      '--api-key',
      KEY,
      '--events',
      EVENTS.join(','),
      '--forward-to',
      url,
      '--forward-connect-to',
      url,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const log = (buf) => {
    for (const line of String(buf).split(/\r?\n/)) {
      // Never echo the signing secret.
      if (line.trim()) console.log(`[webhook] ${line.replace(/whsec_\w+/g, 'whsec_…')}`);
    }
  };
  child.stdout.on('data', log);
  child.stderr.on('data', log);
  child.on('exit', (code) => {
    if (code !== null && code !== 0)
      console.warn(`[webhook] forwarder exited (${code}). The server keeps running.`);
  });
  return child;
}

const forwarder = startForwarder();
const stop = () => {
  forwarder?.kill();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.on('exit', () => forwarder?.kill());

await import('../server/index.js');
