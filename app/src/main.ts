import * as chain from './chain.ts';
import { runReleaseOnce } from './agent.ts';
import { loopsToStart, releaseLoopOn } from './loops.ts';
import { syncReceipts } from './receipts.ts';
import { createApp } from './server.ts';
import { purgeExpired, startRetentionClocks } from './uploads.ts';

// Serves the owner and payee pages, releases eligible blocks (unless RELEASE_LOOP=off), keeps the receipts current, and ends
// the retention of client material. The routes have no login, so the server listens on localhost only.

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT ?? 3000);
const LOOP_EVERY_MS = 15_000;
// RELEASE_LOOP=off turns the release loop off. Then no release, settlement, or expired refund goes out on its own.
const RELEASE_ON = releaseLoopOn(process.env.RELEASE_LOOP);

/** Wraps one step of a loop so that a run never overlaps the previous one. A failed run is logged and tried on the next tick. */
function loop(name: string, step: () => Promise<void>): () => Promise<void> {
  let busy = false;
  return async () => {
    if (busy) return;
    busy = true;
    try {
      await step();
    } catch (error) {
      console.error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      busy = false;
    }
  };
}

const release = loop('release', async () => {
  for (const outcome of await runReleaseOnce()) {
    const detail = outcome.txHash ?? outcome.reason ?? '';
    console.log(`block ${outcome.id} ${outcome.action}: ${outcome.outcome} ${detail}`.trimEnd());
  }
});

// The first sync reads every block since the contract was created, so it can take minutes. It runs apart from the release loop.
const sync = loop('sync', async () => {
  const stored = await syncReceipts();
  if (stored > 0) console.log(`receipts: ${stored} new`);
});

// A retention clock starts when a block closes, and client material is removed 30 days after its clock starts.
const retention = loop('retention', async () => {
  const now = new Date();
  startRetentionClocks((await chain.readState()).blocks, now);
  const removed = purgeExpired(now);
  if (removed > 0) console.log(`retention: removed ${removed} brief texts and delivery files`);
});

createApp().listen(PORT, HOST, () => {
  console.log(`Payout blocks: http://${HOST}:${PORT}/owner.html and http://${HOST}:${PORT}/payee.html`);
  if (!RELEASE_ON) console.log('Release loop off (RELEASE_LOOP=off): no release, settlement, or refund goes out on its own.');
});

for (const tick of loopsToStart({ release, sync, retention }, RELEASE_ON)) {
  void tick();
  setInterval(() => void tick(), LOOP_EVERY_MS);
}
