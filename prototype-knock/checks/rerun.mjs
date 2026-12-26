// PROTOTYPE, throwaway. Run: node --env-file=.env prototype-knock/checks/rerun.mjs
// Independent parts, run together. Each polls until settled, up to 25 seconds.
import Knock from "@knocklabs/node";
import { randomUUID } from "node:crypto";
const knock = new Knock({ apiKey: process.env.KNOCK_API_KEY, maxRetries: 0, timeout: 10000 });
const FEED = "35a5bb25-072d-4880-be39-3682a8507f6c";
const run = randomUUID().slice(0, 8);
const id = (n) => `prototype-check-${run}-${n}`;
const inline = (n) => ({ id: id(n) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const trigger = (body, key) => knock.workflows.trigger("prototype-checks", body, key ? { headers: { "Idempotency-Key": key } } : {}).asResponse()
  .then(async (r) => ({ status: r.status, replayed: r.headers.get("idempotent-replayed"), run: (await r.json()).workflow_run_id }))
  .catch((e) => ({ status: e.status, error: e.error ?? e.message }));
const messages = async (q) => { const out = []; for await (const m of knock.messages.list({ page_size: 50, ...q })) out.push(m); return out; };
const byEvent = (e) => messages({ trigger_data: JSON.stringify({ event_id: e }) });
// Settled = same count for three polls in a row, 2 seconds apart.
async function settle(read) {
  let last = -1, same = 0;
  for (let i = 0; i < 12 && same < 3; i++) { await sleep(2000); const n = (await read()).length; same = n === last && n > 0 ? same + 1 : 0; last = n; }
  return read();
}
const names = (l) => l.map((m) => String(m.recipient).split("-").pop()).sort().join(",");

async function sameTime() {
  const e = `evt-${run}-same`, body = { recipients: ["ada", "ben", "cat"].map(inline), data: { event_id: e, push_to: [] } };
  const calls = await Promise.all(Array.from({ length: 5 }, () => trigger(body, e)));
  return { calls, messages: names(await settle(() => byEvent(e))) };
}
async function oneAfterAnother() {
  const e = `evt-${run}-seq`, body = { recipients: ["dee", "eli"].map(inline), data: { event_id: e, push_to: [] } };
  const calls = []; for (let i = 0; i < 3; i++) { calls.push(await trigger(body, e)); await sleep(1500); }
  const list = await settle(() => byEvent(e));
  return { calls, messages: names(list), byRunId: names(await messages({ workflow_run_id: calls[0].run })) };
}
async function over50() {
  const calls = await Promise.all(Array.from({ length: 60 }, (_, n) => trigger({ recipients: [inline("fay")], data: { event_id: `evt-${run}-b${n}`, push_to: [], n } })));
  const read = async () => { // whole feed, 50 at a time
    const pages = []; let after;
    do { const p = await (await knock.users.feeds.listItems(id("fay"), FEED, { page_size: 50, after }).asResponse()).json(); pages.push(p); after = p.page_info.after; } while (after);
    read.pages = pages; return pages.flatMap((p) => p.entries);
  };
  const all = await settle(read);
  const statuses = {}; for (const c of calls) statuses[c.status] = (statuses[c.status] ?? 0) + 1;
  return { statuses, pages: read.pages.map((p) => p.entries.length), distinct: new Set(all.map((x) => x.data.n)).size, unseen: read.pages[0].meta.unseen_count, inSendOrder: all.every((x, i) => i === 0 || all[i - 1].data.n > x.data.n) };
}
const parts = { sameTime, oneAfterAnother, over50 };
await Promise.all(Object.entries(parts).map(async ([k, f]) => console.log(`\n## ${k}\n` + JSON.stringify(await f().catch((e) => ({ failed: e.message })), null, 1))));
console.log("run", run);
