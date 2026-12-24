# What browser push requires, and where it works

Research for [issue 8](https://github.com/efe-osa/cohort-005-project/issues/8). All sources were checked on **2026-12-24**. Nothing was tested on a device: every statement comes from specs, vendor docs, browser source code or compatibility data. "Inference" marks a conclusion drawn from those sources, not stated by them. Source-code links point at each project's `main` branch, which can be ahead of the released browser.

## Summary

- **Desktop and Android work without installing anything.** Current Chrome, Edge, Firefox and Samsung Internet support push, as does Safari 16+ on macOS 13+.
- **"Closed" matters on desktop.** Closing the tab is fine everywhere. If the whole browser has quit, Android and Mac Safari still receive pushes. Chrome doesn't until it is reopened, and Firefox mostly doesn't.
- **iPhone and iPad need the Home Screen.** Push works only in a site the user has added to their Home Screen (iOS/iPadOS 16.4+), never in a normal browser tab.
- **We get few chances to ask.** Safari and Firefox need a click or tap first. After "Block", the site can't ask again; the user must change a setting.
- **Cadence must add** HTTPS, a service worker, a public/private key pair (VAPID), subscribe and unsubscribe flows, and somewhere to keep subscriptions. A manifest matters mainly for iPhone and iPad.
- **A subscription belongs to the browser, not the user.** Nothing in the platform ends it when someone signs out. Cadence's current sign-out and user switch would leave the previous user's pushes arriving.
- **The service worker can't reliably hide a wrong-user push.** Browsers penalise a push that shows nothing, and Safari and Firefox can show some pushes without running our code. Ending the subscription is what the spec guarantees will stop delivery.
- **Delivery is best effort.** A push can be late, replaced, dropped or expired, and holds about 4 KB.

## 1. Where it works

Versions come from [MDN browser-compat-data 8.1.14](https://unpkg.com/@mdn/browser-compat-data@8.1.14/data.json), dated 2026-12-17 (`api.PushManager`, `api.ServiceWorkerRegistration.showNotification`). It lists Chrome and Edge 159, Firefox 162 and Safari 27.3 as current.

| Browser | Push since | Tab closed | Browser fully quit |
| --- | --- | --- | --- |
| Chrome, Android | 42 | Yes | Yes: Android wakes the browser ([web.dev](https://web.dev/articles/push-notifications-faq)) |
| Firefox, Android | 48 | Yes | Yes, per the same source ("any browser on Android") |
| Samsung Internet | 4 | Yes | Yes, per the same source |
| Chrome, Windows/macOS/Linux | 42 | Yes | No, unless still running in the background ([web.dev](https://web.dev/articles/push-notifications-faq); it names Mac and Windows, Linux is inference) |
| Edge, desktop | 17 | Yes | Probably as Chrome; not stated by Microsoft in what I read |
| Firefox, desktop | 44 | Yes | Generally no. A Windows-only exception is described below |
| Safari, macOS 13+ | 16 | Yes | Yes: Safari "doesn't even need to be running" ([WebKit](https://webkit.org/blog/12945/meet-web-push/)) |
| iPhone/iPad, Home Screen app | iOS 16.4 | Yes | Yes (inference: it uses Apple's system push service and appears "exactly like notifications from other apps", [WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)) |
| iPhone/iPad, ordinary tab | No | – | – |
| Android in-app browsers (WebView) | No | – | – |

Details on desktop:

- **Chrome:** closing every window doesn't always quit it. On macOS it keeps running until quit. On Windows and Linux, background mode is off at first and users can turn it on ([Chromium policy definition](https://raw.githubusercontent.com/chromium/chromium/main/components/policy/resources/templates/policy_definitions/Miscellaneous/BackgroundModeEnabled.yaml)). Edge has the same setting, also off at first ([Microsoft](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies/backgroundmodeenabled)).
- **Firefox:** it normally receives pushes over its own connection to Mozilla ([Firefox docs](https://firefox-source-docs.mozilla.org/dom/push/index.html)). A new Windows-only helper can receive them while Firefox is closed ([Firefox docs](https://firefox-source-docs.mozilla.org/toolkit/mozapps/pushnotificationhelper/index.html)), but it is off by default in the [source preferences](https://raw.githubusercontent.com/mozilla-firefox/firefox/main/browser/app/profile/firefox.js). Mozilla's support page appears to describe a partial rollout; I saw only a search extract because the page blocked me.
- **Messages sent while the browser is off** wait at the browser vendor's push service until they expire, then arrive when the browser is next running ([RFC 8030 §7.2](https://www.rfc-editor.org/rfc/rfc8030#section-7.2)).
- **Private windows:** Chrome doesn't support push in incognito and disguises that as a refused permission ([Chromium source](https://raw.githubusercontent.com/chromium/chromium/main/content/browser/push_messaging/push_messaging_manager.cc)). I did not establish Firefox's or Safari's behaviour.

**For Cadence:** desktop and Android are reachable from an ordinary tab. A desktop user whose browser is shut may see a Notification hours later or not at all, so push can't be the only record of it.

## 2. iPhone and iPad

What the user must do: add Cadence to the Home Screen, open it from there, tap something that asks, then allow notifications ([WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)). In an ordinary tab the `Notification` object doesn't exist (compat data, `api.Notification.requestPermission_static`), so we can detect that push isn't available. I found no change to the rule in Apple's Safari release notes from [26](https://developer.apple.com/documentation/safari-release-notes/safari-26-release-notes) to [27.3](https://developer.apple.com/documentation/safari-release-notes/safari-27_3-release-notes).

What Cadence would add:

- **iOS 16.4 to 18:** a web manifest with `display` set to `standalone` or `fullscreen` (or the older Apple meta tag). Without one the icon is only a bookmark ([WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)).
- **iOS 26 and later:** nothing strictly required. Every site added opens as a web app unless the user turns that off ([WebKit](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/)). The compat data still says a non-default `display` is needed, so shipping a manifest satisfies both.
- **Icons**, from the manifest or an `apple-touch-icon`; otherwise iOS makes a one-letter icon (same 16.4 post).
- **Instructions in the product.** I found no documented way for a page to trigger Add to Home Screen on iOS.

Home Screen apps keep their data separate from Safari ([WebKit](https://webkit.org/tracking-prevention/)), so users should expect to sign in again there (inference). They are also exempt from Safari's 7-day storage clean-up (same source).

Since 18.4, iOS also supports **declarative push**, where the message itself describes the notification and no service worker is needed ([WebKit](https://webkit.org/blog/16535/meet-declarative-web-push/)). It doesn't remove the Home Screen rule.

## 3. Permission

| | Rule |
| --- | --- |
| **Spec** | Push needs the user's permission, which can persist ([Push API](https://w3c.github.io/push-api/)) |
| **Safari** | Only from a click or tap ([Apple](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)) |
| **Firefox** | Only from a click or tap: since 72 on desktop, 79 on Android (compat data). Otherwise it refuses immediately and shows only an address-bar icon ([Mozilla](https://hacks.mozilla.org/2019/11/upcoming-notification-permission-changes-in-firefox-72/)) |
| **Chrome** | No click required in the docs I read, but it advises asking in context, not on page load ([Chrome](https://developer.chrome.com/blog/notification-prompts-android)) |

**After a refusal**

- **Block:** the site can't ask again. The user must undo it in browser settings ([web.dev](https://web.dev/articles/push-notifications-subscribing-a-user)).
- **Closed or ignored in Chrome:** three dismissals or four ignored prompts pause asking for 7 days. For the quieter prompt it is one and two ([Chromium source](https://raw.githubusercontent.com/chromium/chromium/main/components/permissions/permission_decision_auto_blocker.cc)). These numbers aren't a published promise.

**Measures against unwanted prompts and pushes (Chrome)**

- Sites with low acceptance, and users who often refuse, get a [quieter prompt](https://blog.chromium.org/2020/01/introducing-quieter-permission-ui-for.html) that is easy to miss.
- From Chrome 155, Android uses a [lighter prompt](https://developer.chrome.com/blog/notification-prompts-android) that can time out with no answer. The user can allow later from Chrome's own controls, so the site must watch for the permission changing.
- Chrome [removes permission](https://blog.google/chromium/automatic-notification-permission/) where a user barely engages and the site sends a lot. Installed web apps are exempt.
- Disruptive sites are [limited to no less than 1,000 pushes a minute](https://developer.chrome.com/blog/web-push-rate-limits), with a 429 response above that. Cadence is unlikely to approach this.

**For Cadence:** permission can vanish without the user telling us, so any stored "push is on" setting can be wrong. Permission belongs to the site in that browser, so on a shared browser the next user inherits "allowed" without being asked (inference).

## 4. What Cadence must provide

| Need | Required? | Today |
| --- | --- | --- |
| **HTTPS** | Yes: the API exists only in secure contexts ([Push API](https://w3c.github.io/push-api/)); localhost counts as secure ([MDN](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts)) | Assumed by the map |
| **Service worker** | Yes for Chrome, Edge and Samsung Internet. Optional for declarative push in Safari 18.4+ (18.5 on macOS) and [Firefox 162](https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/162) | None |
| **VAPID key pair** | Required by Chrome, Edge and Samsung Internet (compat data) and by Apple (its docs). Optional in the spec | None |
| **`userVisibleOnly: true`** | A promise that every push shows something. Safari [refuses without it](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebCore/Modules/push-api/PushManager.cpp) | None |
| **Stored subscriptions** | Yes: an address (endpoint) and two keys per subscription | None; the provider may hold them |
| **Manifest and icons** | Not for desktop or Android tabs. Yes for iPhone and iPad before iOS 26 | None; `public/` has only an SVG favicon and images |

- **Placement:** a service worker's reach follows its URL, so covering all of Cadence means serving it from the root. `public/` is the natural place in this repo (inference). It runs only in the browser, so it is separate from server rendering.
- **Endpoints are secrets.** MDN says to keep the URL secret and to protect the subscribe request against cross-site forgery ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Push_API)).
- **Keys tie subscriptions to us.** A subscription accepts pushes only from the private key matching the public key it was created with ([Push API](https://w3c.github.io/push-api/)). If a provider holds the private key and we can't take it with us, changing provider means every browser must subscribe again (inference).
- **Payloads are encrypted** from sender to browser, but the browser vendor still sees timing, frequency and size (Push API). A third-party sender necessarily sees the text (inference).

## 5. Subscription lifecycle

**One per browser.** Each subscription belongs to one service worker registration in one browser, not to an account ([Push API](https://w3c.github.io/push-api/)). Someone with a laptop and phone has two, so Cadence or the provider needs many per user.

**They end without warning.**

- The spec lets a push service expire one at any time, and sending to it must return 404 ([RFC 8030 §7.3](https://www.rfc-editor.org/rfc/rfc8030#section-7.3)). In practice Apple and Mozilla also return 410 ([Apple](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers), [Mozilla](https://mozilla-services.github.io/autopush-rs/errors.html)). Either means delete it.
- `expirationTime` is often empty, yet browsers still expire subscriptions ([web.dev](https://web.dev/articles/push-notifications-subscribing-a-user)).
- The `pushsubscriptionchange` event is meant to announce replacements, but support is uneven. Per the compat data, Chrome has it from 138, Firefox omits the old and new details, and iOS lacks it. Chrome's note covers only [permission being granted again](https://developer.chrome.com/release-notes/138). It can't be relied on alone; comparing the current subscription when Cadence opens is the dependable check (inference).

## 6. Shared browsers: sign-out and switching user

**What the platform guarantees**

- Signing out isn't something the Push API knows about. The subscription and permission stay.
- `unsubscribe()` is the firm stop: afterwards the browser "MUST NOT deliver any further push messages" for it, even if telling the push service fails ([Push API](https://w3c.github.io/push-api/)). The next subscription gets a new endpoint; old ones must not be reused.
- Calling `subscribe()` again without unsubscribing returns the **same** subscription (Push API). If user B subscribes after user A, both accounts can point at one endpoint unless the server moves it.

**What Cadence does today**

- [`api.logout.ts`](../../app/routes/api.logout.ts) and [`api.switch-user.ts`](../../app/routes/api.switch-user.ts) only change the cookie. `login.tsx` and `signup.tsx` also set the user.
- [`session.ts`](../../app/lib/session.ts) sets no expiry on the cookie, so it normally ends with the browser session. That is a sign-out with **no request and no code running**, while the subscription survives (inference from the code and spec).

**Options and their limits**

| Approach | What it stops | What it misses |
| --- | --- | --- |
| Browser calls `unsubscribe()` | All later pushes, including queued ones | Needs our page to run; no help when the session simply ends |
| Server or provider unlinks the endpoint | New sends | Pushes already accepted and waiting, possibly for weeks (section 7) |
| Service worker checks who is signed in before showing | Wrong-user text, if it can reach the server | Can't quietly show nothing; doesn't run for some declarative pushes |
| `Clear-Site-Data: "storage"` on sign-out | Removes the service worker ([spec](https://www.w3.org/TR/clear-site-data/)) | May not end the subscription (below); also wipes the saved theme |
| Push text with nothing personal | Harm from a leak | The push still appears |

**Three traps**

1. **Showing nothing is penalised.** Safari removes the subscription; its [source](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebKit/Shared/WebPushDaemonConstants.h) sets the limit at 3. Chrome allows a small budget, then [shows its own generic notification](https://raw.githubusercontent.com/chromium/chromium/main/chrome/browser/push_messaging/push_messaging_notification_manager.cc). Firefox applies a [quota](https://raw.githubusercontent.com/mozilla-firefox/firefox/main/dom/push/PushRecord.sys.mjs).
2. **Declarative pushes can bypass our check.** In Safari and Firefox 162+, a message in the declarative format is shown directly. Even when marked `mutable`, the service worker can replace it but not suppress it: if it shows nothing, the original appears (Push API). A provider that sends this format would defeat a service-worker check.
3. **Removing the service worker may not end the subscription.** The spec exempts subscriptions scoped to the site root, which is the scope Cadence would use. WebKit [confirms](https://webkit.org/blog/16535/meet-declarative-web-push/) that the subscription survives. Chromium's [source](https://raw.githubusercontent.com/chromium/chromium/main/chrome/browser/push_messaging/push_messaging_service_impl.cc) does end it.

**Notifications already on screen** stay after sign-out. The page can list and close them with `getNotifications()` and `close()` ([Notifications spec](https://notifications.spec.whatwg.org/)).

**For Cadence:** explicit sign-out and switching can be made safe by unsubscribing in the browser and unlinking on the server. A session that just ends can't be fully covered by the platform. Longer-lived sessions, text without personal details, or accepting the risk are the remaining choices.

## 7. Limits on content and delivery

| Limit | Value |
| --- | --- |
| **Size** | Services must accept 4,096 bytes ([RFC 8030](https://www.rfc-editor.org/rfc/rfc8030#section-7.2)), leaving at most 3,993 for content after encryption ([RFC 8291 §4](https://www.rfc-editor.org/rfc/rfc8291#section-4)). Apple's limit is 4 KB. Mozilla warns that some bridged (mobile) deliveries may allow [only 2,744](https://mozilla-services.github.io/autopush-rs/http.html) |
| **Waiting time** | The sender sets it (`TTL`), and a service may shorten it. Maximums: [28 days at Google](https://firebase.google.com/docs/cloud-messaging/customize-messages/setting-message-lifespan), 30 at [Apple](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers), about 30 at [Mozilla](https://mozilla-services.github.io/autopush-rs/errors.html). Zero means now or never |
| **Replacing** | A `Topic` replaces an undelivered push with the same topic ([RFC 8030 §5.4](https://www.rfc-editor.org/rfc/rfc8030#section-5.4)) |
| **Buttons** | Chrome, Edge and Firefox 152+. Not Safari |
| **Large image** | Chrome and Edge only |
| **Grouping by `tag`** | Not effective in Safari |

The last three rows come from the compat data (`api.Notification.actions`, `.image`, `.tag`). Title, body and a link are the safe common ground.

A success response (201) means the push service accepted the message, not that anyone saw it. The user's system settings, such as Focus on Apple devices, can also hold notifications back.

## 8. Testing on localhost

- **Works:** browsers treat `http://localhost` as secure, including for service workers ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers)). Real pushes should arrive too, because the push service talks to the browser and never to Cadence. That only needs outbound internet (inference).
- **Exception:** the spec rejects subscribing through `window.pushManager` when the page isn't `https`. Going through the service worker doesn't have that check ([Push API](https://w3c.github.io/push-api/)).
- **Chrome DevTools** can [imitate a push](https://developer.chrome.com/docs/devtools/progressive-web-apps) with no server or provider.
- **iPhone and iPad:** `localhost` there means the device itself, so testing needs an HTTPS address it can reach (inference).
- **DevUI switching:** each switch is the shared-browser case, so developers will hit section 6 constantly.
- **Not suitable:** incognito windows in Chrome.
- **Automated tests:** `npm run test` can cover server logic, but not the permission prompt or real delivery (inference).

## Not verified

- Any behaviour on a real device or browser.
- Edge with the browser fully quit, and push in Firefox or Safari private windows.
- How widely Firefox's closed-browser helper on Windows is available.
- How long Chrome's web subscriptions last when unused. Google's published 270-day figure is [for Android registrations](https://firebase.google.com/docs/cloud-messaging/manage-tokens).
- Whether Android battery savers or force-stopping the browser block pushes.
- Whether any candidate provider sends the declarative format, or lets us keep our own VAPID keys. That belongs to the provider ticket.
