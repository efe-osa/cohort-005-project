import puppeteer from "puppeteer-core"; import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
export const O = "http://localhost:5299", sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function start(name) {
  const t0 = Date.now(), say = (k, v = "") => console.log(`[${name}] +${((Date.now() - t0) / 1000).toFixed(1)}s ${k} ${JSON.stringify(v)}`);
  const b = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, userDataDir: mkdtempSync(join(tmpdir(), "push-proto-")), args: ["--no-first-run"], ignoreDefaultArgs: ["--disable-background-networking"] });
  const end = () => { b.process()?.kill("SIGKILL"); process.exit(); }; setTimeout(() => { say("TIME LIMIT"); end(); }, 55000);
  await b.defaultBrowserContext().overridePermissions(O, ["notifications"]);
  const p = await b.newPage(); p.setDefaultTimeout(8000);
  const has = (t) => p.waitForFunction((t) => [...document.querySelectorAll("button")].some((e) => e.textContent.trim() === t), {}, t);
  const click = async (t) => { await has(t); await p.evaluate((t) => [...document.querySelectorAll("button")].find((e) => e.textContent.trim() === t).click(), t); };
  const st = () => p.evaluate(async () => { const s = await (await fetch("/prototype/push")).json(); const r = await navigator.serviceWorker.getRegistration(); const sub = await r?.pushManager.getSubscription(); return { user: s.userId, on: !!s.endpoint && sub?.endpoint === s.endpoint, browserOn: !!sub, shown: ((await r?.getNotifications()) ?? []).length }; });
  const until = async (f, ms = 8000) => { const t = Date.now(); let s; do { s = await st().catch(() => null); if (s && f(s)) return { ...s, ms: Date.now() - t }; await sleep(250); } while (Date.now() - t < ms); return { TIMEOUT: true, ...s }; };
  const post = (body) => p.evaluate(async (body) => { const r = await fetch("/prototype/push", { method: "POST", body: new URLSearchParams(body) }); return { status: r.status, body: r.ok ? await r.json() : null }; }, body);
  const user = async (label, id) => { await click(label); return until((s) => s.user === id); };
  await p.goto(O + "/courses", { waitUntil: "load" }); await has("Learner"); await sleep(1500);
  return { b, p, say, end, click, st, until, post, user };
}
