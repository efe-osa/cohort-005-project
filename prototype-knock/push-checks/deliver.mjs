import { start, sleep } from "./lib.mjs";
const [,, label, id, wait] = process.argv; const x = await start(`${label} wait=${wait}`);
await x.user(label, +id); await x.click("Turn on push"); x.say("on", await x.until((s) => s.on)); await sleep(+wait);
for (let i = 1; i <= 3; i++) {
  if (!(await x.st()).on) { await x.p.reload({ waitUntil: "load" }); x.say("back on after reload", await x.until((s) => s.on)); }
  const r = await x.post({ intent: "send" }); x.say(`push ${i}`, { results: r.body?.results, ...(await x.until((s) => s.shown >= 1, 9000)) });
  await x.p.evaluate(async () => { for (const n of await (await navigator.serviceWorker.getRegistration()).getNotifications()) n.close(); });
}
x.end();
