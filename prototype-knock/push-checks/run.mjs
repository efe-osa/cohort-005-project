import puppeteer from "puppeteer-core";
import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const O = "http://localhost:5299", sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: process.env.HEADFUL ? false : true, userDataDir: mkdtempSync(join(tmpdir(), "push-proto-")), args: ["--no-first-run"], ignoreDefaultArgs: ["--disable-background-networking", "--disable-component-extensions-with-background-pages"] });
const say = (k, v) => console.log(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
try {
  await b.defaultBrowserContext().overridePermissions(O, ["notifications"]);
  const p = await b.newPage(); p.setDefaultTimeout(8000);
  p.on("pageerror", (e) => say("PAGE ERROR", e.message));
  p.on("console", (m) => /hydrat|error/i.test(m.text()) && m.type() === "error" && say("console", m.text().slice(0, 200)));
  const st = () => p.evaluate(async () => { const s = await (await fetch("/prototype/push")).json(); const r = await navigator.serviceWorker.getRegistration(); const sub = await r?.pushManager.getSubscription(); const ns = (await r?.getNotifications()) ?? []; return { user: s.userId, wants: s.wants, serverOn: !!s.endpoint, browserOn: !!sub, match: sub?.endpoint === s.endpoint, shown: ns.map((n) => n.body.slice(0, 20)), clearMs: window.prototypeClearMs, log: s.log.slice(-2), endpoint: sub?.endpoint.slice(-8) }; });
  const until = async (f, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const s = await st().catch(() => null); if (s && f(s)) return { ...s, waited: Date.now() - t }; await sleep(300); } return { TIMEOUT: true, ...(await st()) }; };
  const click = (t) => p.evaluate((t) => { const x = [...document.querySelectorAll("button")].find((e) => e.textContent.trim() === t); if (!x) throw new Error("no button " + t); x.click(); }, t);
  const go = (u) => p.goto(O + u, { waitUntil: "load" });
  const user = async (label, id) => { await p.waitForFunction((l) => [...document.querySelectorAll("button")].some((e) => e.textContent.trim() === l), {}, label); await click(label); return until((s) => s.user === id); };
  const signOut = async () => { await p.evaluate(() => document.querySelector('button[title="Sign out"]').click()); return until((s) => s.user === null); };
  await go("/courses"); await sleep(2500);
  say("1 signed in as 5", await user("Learner", 5)); await sleep(800);
  await click("Turn on push"); say("2 turned on", await until((s) => s.serverOn && s.match));
  await click("Push me now"); say("3 real push shown", await until((s) => s.shown.length === 1));
  say("4 switch to 2", await user("Instructor", 2)); await sleep(1500); say("4b settled", await st());
  say("5 back to 5, restored", (await user("Learner", 5), await until((s) => s.serverOn && s.match)));
  say("6 sign out", await signOut()); await sleep(1000); say("6b settled", await st());
  await go("/courses"); await sleep(1500);
  say("7 sign in, restored", (await user("Learner", 5), await until((s) => s.serverOn && s.match)));
  // session disappears without a sign-out
  const cookies = (await b.cookies()).filter((c) => c.name === "cadence_session"); await b.deleteCookie(...cookies);
  await go("/courses"); say("8 session lost, cleaned on next page", await until((s) => !s.browserOn && !s.serverOn));
  await user("Learner", 5); await until((s) => s.serverOn && s.match); await sleep(500);
  await click("Turn off push"); say("9 turned off", await until((s) => !s.wants && !s.browserOn));
  await user("Instructor", 2); await user("Learner", 5); await sleep(2500); say("9b stays off after switching", await st());
} catch (e) { say("FAILED", e.stack); } finally { await b.close(); }
