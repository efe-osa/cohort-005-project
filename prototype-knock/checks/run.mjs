// PROTOTYPE, throwaway. Run: node --env-file=.env prototype-knock/checks/run.mjs
// Checks what the Notifications spec assumes about Knock. Development only,
// made-up people. Prints raw facts, not a pass/fail opinion.
import Knock from "@knocklabs/node";
import { randomUUID } from "node:crypto";
if (!process.env.KNOCK_API_KEY) throw new Error("KNOCK_API_KEY missing");
const knock = new Knock({ apiKey: process.env.KNOCK_API_KEY, maxRetries: 0, timeout: 10000 });
const FEED = "35a5bb25-072d-4880-be39-3682a8507f6c";
const run = randomUUID().slice(0, 8);
const id = (n) => `prototype-check-${run}-${n}`;
const person = (n) => ({ id: id(n), email: `${n}-${run}@example.com` });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const trigger = (body, key) => knock.workflows.trigger("prototype-checks", body, key ? { headers: { "Idempotency-Key": key } } : {}).asResponse()
  .then(async (r) => ({ status: r.status, replayed: r.headers.get("idempotent-replayed"), body: await r.json() }))
  .catch((e) => ({ status: e.status, error: e.error ?? e.message }));
const feed = async (n, q = {}) => (await knock.users.feeds.listItems(id(n), FEED, { page_size: 50, ...q }).asResponse()).json();
const messages = async (q) => { const out = []; for await (const m of knock.messages.list({ page_size: 50, ...q })) out.push(m); return out; };
const brief = (m) => ({ to: String(m.recipient).split("-").pop(), channel: m.channel?.type ?? m.channel_id, status: m.status, event: m.data?.event_id });
const show = (title, value) => console.log(`\n## ${title}\n${JSON.stringify(value, null, 1)}`);

// 1 + 3. One event, two people, one wants the second channel; same key twice, at once and later
const e1 = `evt-${run}-1`;
const body = { recipients: [person("ada"), person("ben")], data: { event_id: e1, push_to: [id("ada")] } };
const together = await Promise.all([trigger(body, e1), trigger(body, e1), trigger(body, e1)]);
show("same key, three at once", together);
await sleep(1000);
show("same key, later", await trigger(body, e1));
show("same key, different content", await trigger({ ...body, data: { ...body.data, changed: true } }, e1));
await sleep(8000);
show("feed entries", { ada: (await feed("ada")).entries.length, ben: (await feed("ben")).entries.length });

// 2. Look an event up from our own id
for (const [name, q] of [["trigger_data JSON", { trigger_data: JSON.stringify({ event_id: e1 }) }], ["unknown event", { trigger_data: JSON.stringify({ event_id: "evt-nope" }) }], ["by run id", { workflow_run_id: together.find((t) => t.body)?.body.workflow_run_id }]]) {
  show(`lookup: ${name}`, await messages(q).then((l) => l.map(brief)).catch((e) => ({ status: e.status, error: e.error ?? e.message })));
}

// 2b. Missing or empty push_to
const e2 = `evt-${run}-2`, e3 = `evt-${run}-3`;
await trigger({ recipients: [person("ada")], data: { event_id: e2, push_to: [] } });
await trigger({ recipients: [person("ada")], data: { event_id: e3 } });
// 7. One bad recipient among good ones
show("one invalid recipient", await trigger({ recipients: [person("ada"), { email: "no-id@example.com" }], data: { event_id: `evt-${run}-4`, push_to: [] } }));
show("unknown recipient id", await trigger({ recipients: [id("ben"), id("never-seen")], data: { event_id: `evt-${run}-5`, push_to: [] } }));
await sleep(8000);
for (const n of [2, 3, 4, 5]) show(`messages for event ${n}`, (await messages({ trigger_data: JSON.stringify({ event_id: `evt-${run}-${n}` }) })).map(brief));

// 5. Failed second-channel messages
await sleep(5000);
const failed = await messages({ status: ["undelivered", "bounced"], source: "prototype-checks" }).catch((e) => ({ status: e.status, error: e.error }));
show("undelivered or bounced", Array.isArray(failed) ? failed.map(brief) : failed);
const mail = (await messages({ trigger_data: JSON.stringify({ event_id: e1 }) })).filter((m) => m.channel_id !== FEED && m.channel?.id !== FEED);
show("second-channel message, raw status", mail.map((m) => ({ ...brief(m), id: m.id })));

// 6. More than 50
const bulk = await Promise.all(Array.from({ length: 60 }, (_, i) => trigger({ recipients: [id("cat")], data: { event_id: `evt-${run}-b${i}`, push_to: [], n: i } })));
show("60 triggers at once", bulk.reduce((a, b) => ({ ...a, [b.status]: (a[b.status] ?? 0) + 1 }), {}));
await sleep(12000);
const p1 = await feed("cat"); const p2 = p1.page_info.after ? await feed("cat", { after: p1.page_info.after }) : null;
const ns = [...p1.entries, ...(p2?.entries ?? [])].map((e) => e.data.n);
show("paging", { page1: p1.entries.length, page2: p2?.entries.length, unseen: p1.meta.unseen_count, distinct: new Set(ns).size, more: p2?.page_info.after });
console.log(`\nrun id ${run}`);
