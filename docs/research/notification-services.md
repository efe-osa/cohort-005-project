# Hosted notification services for Cadence

Research for [issue 7](https://github.com/efe-osa/cohort-005-project/issues/7). All sources were checked on 2026-12-24. Prices are list prices in US dollars before tax. Package details come from the npm registry. This page gives a shortlist, not a choice.

## Summary

- **Shortlist: Novu, Knock, Courier and SuprSend.** Each stores and delivers an in-app feed, supports React 19, offers a build-your-own-UI route, and has a free tier of 10,000 units a month.
- **Only SuprSend sends browser push itself.** Novu, Knock and Courier pass push to a service we connect, such as Firebase Cloud Messaging (FCM, free) or OneSignal. We would write the browser side: permission, service worker, and saving and removing tokens.
- **Free tiers cover about 1,000 monthly users only at light volume.** At 10,000 users, our example volumes cost from $42 to $750 a month, depending on provider.
- **Feed history differs a lot.** Knock has no limit, Courier keeps 1 year, and Novu keeps 30 days on Free and 90 on Pro. SuprSend's limit was not found.
- **Duplicate protection and retries differ too.** Knock, Courier and SuprSend document a self-service idempotency key. Novu's must be switched on by its support team, and Novu does not retry a failed push or email.
- **SuprSend's grouping and preferences need its $250 Business plan.**
- **Not tested:** no account was created and no SDK was run. Server rendering was checked from docs and published source only.

## The market

| Service                        | Result                             | Reason                                                                                                                                                                                                                                                                                          |
| ------------------------------ | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Novu, Knock, Courier, SuprSend | Shortlisted                        | Meet the map's constraints                                                                                                                                                                                                                                                                      |
| MagicBell                      | Looked at closely, not shortlisted | Free plan is [1,000 deliveries a month, then $249](https://www.magicbell.com/pricing). It has a React inbox and [its own web push button](https://www.magicbell.com/docs/libraries/magicbell-react), but I found no documentation for duplicate protection, grouping, retries or feed retention |
| OneSignal                      | Push only                          | Its [pricing page](https://onesignal.com/pricing) lists web push, email and in-app messages, but no stored feed. It can be the push service behind Novu, Knock or Courier                                                                                                                       |
| Stream Activity Feeds          | Ruled out                          | Has notification feeds, but goes from free to [$499 a month or more](https://getstream.io/activity-feeds/pricing/), and the page does not mention push or email                                                                                                                                 |
| Liveblocks                     | Ruled out                          | Free plan stops at [200 custom notification events](https://liveblocks.io/pricing)                                                                                                                                                                                                              |
| Pingram (was NotificationAPI)  | Ruled out                          | Its [summary](https://www.pingram.io/llms.txt) lists an in-app component, but its [pricing](https://www.pingram.io/pricing) covers email, SMS and voice, and web push is not listed                                                                                                             |
| Notifly                        | Ruled out for now                  | Hosted service [built on Novu's engine](https://notifly.io/), with little public detail on its inbox or push                                                                                                                                                                                    |
| Engagespot                     | Ruled out                          | [Its website](https://engagespot.co/) returned 404, and its [React package](https://www.npmjs.com/package/@engagespot/react-component) was last changed in May 2025. I could not confirm whether it has closed                                                                                  |

## In-app feed

|          | Ready-made React feed                                                     | Restyling                                                                                                   | Build our own UI                                                                                     |
| -------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Novu     | [`<Inbox />`](https://docs.novu.co/platform/inbox/setup-inbox.md)         | [Theme, variables, per-element styles, icons](https://docs.novu.co/platform/inbox/configuration/styling.md) | [Hooks such as `useNotifications`](https://docs.novu.co/platform/inbox/headless-mode.md)             |
| Knock    | [Feed components](https://docs.knock.app/in-app-ui/feeds/overview.md)     | [CSS variables, replaceable CSS, `renderItem`](https://docs.knock.app/in-app-ui/feeds/styling.md)           | [Hooks and client store](https://docs.knock.app/in-app-ui/react/headless/feed.md), plus a feed API   |
| Courier  | [`<CourierInbox />`](https://www.courier.com/docs/in-app/add-an-inbox.md) | [Light and dark theme objects](https://www.courier.com/docs/in-app/customize-the-inbox.md)                  | [Replace parts, or build from the data](https://www.courier.com/docs/in-app/build-a-custom-inbox.md) |
| SuprSend | [`<Inbox />`](https://docs.suprsend.com/docs/react-in-app-feed.md)        | `theme` prop and custom components                                                                          | [Hooks in `@suprsend/react-core`](https://docs.suprsend.com/docs/react-sdk-headless-feed.md)         |

For all four, the hooks route fits Cadence's Tailwind and shadcn components best, because we would render our own markup.

Provider branding stays on the free plans of [Novu](https://novu.co/pricing), [Knock](https://knock.app/pricing) and [SuprSend](https://www.suprsend.com/pricing). I could not find Courier's position.

## React 19, React Router 8 and Node

**React 19:** the npm peer ranges allow it for [`@novu/react` 3.22.0](https://www.npmjs.com/package/@novu/react), [`@knocklabs/react` 0.15.1](https://www.npmjs.com/package/@knocklabs/react), [`@trycourier/courier-react` 9.3.12](https://www.npmjs.com/package/@trycourier/courier-react) and [`@suprsend/react` 1.7.0](https://www.npmjs.com/package/@suprsend/react). SuprSend's range is an open `>= 16.8.0`, which is a weaker promise.

**Server rendering:** none of the four publishes a React Router 8 guide that I found.

- **Novu** publishes a [separate server build](https://unpkg.com/@novu/react@3.22.0/dist/esm/server/index.js) that renders placeholders. It also has a [Remix guide](https://docs.novu.co/platform/quickstart/remix.md).
- **Courier** says its components [render on the client only](https://www.courier.com/docs/sdk-libraries/courier-react-web.md).
- **Knock and SuprSend:** I found no clear statement.

In every case, expect the feed to appear after the page loads in the browser. React Router's [`.client` modules](https://reactrouter.com/api/framework-conventions/client-modules) keep browser-only code off the server; their exports are `undefined` there. An unread count in the first server response would need our own API call. That is my inference, not a vendor statement.

**Node:** all four have a server SDK: [`@novu/api`](https://www.npmjs.com/package/@novu/api), [`@knocklabs/node`](https://www.npmjs.com/package/@knocklabs/node), [`@trycourier/courier`](https://www.npmjs.com/package/@trycourier/courier) and [`@suprsend/node-sdk`](https://www.npmjs.com/package/@suprsend/node-sdk). I did not run them on Node 22.

## Locking a feed to its user

|          | Method                                                                                                          | Watch for                                                                                                                                                             |
| -------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Novu     | Our server asks Novu for a [subscriber token](https://docs.novu.co/platform/sdks/authenticate-subscribers)      | Tokens are still rolling out, so some accounts must ask support. The older HMAC method is [deprecated](https://docs.novu.co/platform/inbox/prepare-for-production.md) |
| Knock    | Our server signs a [JWT (RS256)](https://docs.knock.app/in-app-ui/security-and-authentication.md)               | Enforcement is off by default. Turn on enhanced security mode in production                                                                                           |
| Courier  | Our server asks Courier for a [scoped, expiring JWT](https://www.courier.com/docs/in-app/authenticate-users.md) | We choose the expiry                                                                                                                                                  |
| SuprSend | Our server signs a [JWT (ES256)](https://docs.suprsend.com/docs/client-authentication.md)                       | Enforcement is a switch. Turn it on in production                                                                                                                     |

Each one trusts our session to say who the user is. Cadence's current email-only login and hardcoded session secret would undermine all four, so real login has to ship first, as the map says.

## Browser push

|          | Who sends it                                                                                                                                                                | What we build                                                                                                                                                   |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Novu     | A connected service: [FCM, OneSignal](https://docs.novu.co/platform/integrations/push.md), [Pushpad](https://docs.novu.co/platform/integrations/push/pushpad.md) and others | Permission prompt, service worker, token saving and removal                                                                                                     |
| Knock    | A connected service. Its FCM page [covers web push](https://docs.knock.app/integrations/push/firebase.md)                                                                   | Same                                                                                                                                                            |
| Courier  | A connected service such as [FCM or OneSignal](https://www.courier.com/docs/integrations/push/overview.md)                                                                  | Same. Web is an accepted [token platform](https://www.courier.com/docs/api-reference/device-tokens/add-a-token-to-a-user.md), but I found no browser push guide |
| SuprSend | [SuprSend, with VAPID keys](https://docs.suprsend.com/docs/react-webpush.md)                                                                                                | A small service worker file and a button that calls `registerPush()`                                                                                            |

- **FCM** is [free](https://firebase.google.com/pricing). It needs [HTTPS, a service worker and a VAPID key](https://firebase.google.com/docs/cloud-messaging/js/client).
- **OneSignal's** free plan includes ["10,000 free web push"](https://onesignal.com/pricing). I read that as subscribers, because paid plans charge per web push subscriber.
- **Courier with FCM:** by default Courier sends a [data-only message](https://www.courier.com/docs/integrations/push/firebase-fcm.md) shaped for its mobile SDKs. A web app would probably have to turn that setting off or draw the notification itself. Test this before relying on it.

I searched the published browser code of `@novu/js`, `@trycourier/courier-js` and the main `@knocklabs/client` files. None of it refers to `pushManager` or `serviceWorker`, which supports the table above.

### Four push questions

These came from the push research in issue 8. For Novu, Knock and Courier the answers depend on the connected push service, so FCM and OneSignal are listed instead.

| Question                                  | FCM (behind Novu, Knock or Courier)                                                                                                                                                                                                                                                                                                 | OneSignal (behind Novu, Knock or Courier)                                                                                                                                              | SuprSend                                                                                                                                                             |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Our own VAPID keys?**                | **Yes.** We can [import our own public and private keys](https://firebase.google.com/docs/cloud-messaging/js/client). Export of a Firebase-generated key: not verified                                                                                                                                                              | [OneSignal manages the keys](https://documentation.onesignal.com/docs/en/web-push-for-ios.md). No import or export found                                                               | The public key [comes from its dashboard](https://docs.suprsend.com/docs/react-webpush.md). No import or export of the private key found                             |
| **2. Declarative web push?**              | Not found in the [message reference](https://firebase.google.com/docs/reference/fcm/rest/v1/projects.messages). Its [service worker code](https://github.com/firebase/firebase-js-sdk/blob/main/packages/messaging/src/listeners/sw-listeners.ts) displays the message                                                              | **Not used.** OneSignal says to [keep its service worker](https://documentation.onesignal.com/docs/en/web-push-for-ios.md)                                                             | Not documented. Its [service worker](https://unpkg.com/@suprsend/web-sdk@5.6.1/public/serviceworker.js) reads a flat, non-declarative format and displays it         |
| **3. Sign-out unsubscribes the browser?** | **Yes, if we call it.** `deleteToken()` revokes the token and [calls `unsubscribe()`](https://github.com/firebase/firebase-js-sdk/blob/main/packages/messaging/src/internals/token-manager.ts). We must also remove the token from Novu, Knock or Courier                                                                           | **No.** `logout()` [unlinks the user](https://documentation.onesignal.com/docs/en/web-sdk-reference.md). With identity verification on, it also disables the subscription at OneSignal | **No.** `reset()` [removes the subscription on the server](https://unpkg.com/@suprsend/web-sdk@5.6.1/dist/es/index.js) by default, but never calls `unsubscribe()`   |
| **4. Service worker file**                | Default is [`/firebase-messaging-sw.js`](https://firebase.google.com/docs/cloud-messaging/js/client). We can [pass our own registration](https://github.com/firebase/firebase-js-sdk/blob/main/packages/messaging/src/api/getToken.ts), and its code [can be imported](https://firebase.google.com/docs/cloud-messaging/js/receive) | [Root, subfolder, or imported into ours](https://documentation.onesignal.com/docs/en/onesignal-service-worker.md)                                                                      | Must be at the site root, but [the name can be ours](https://docs.suprsend.com/docs/react-webpush.md). Its code loads by `importScripts`, so our file can include it |

What follows from this:

1. **Leaving is easiest with FCM.** The Firebase project would be ours, so dropping Novu, Knock or Courier leaves the FCM tokens valid, provided we keep a copy. Leaving SuprSend or OneSignal probably means every browser must subscribe again, because no key export was found.
2. **Nobody documents sending declarative push**, so there is no setting to turn off. For FCM and SuprSend this rests on finding nothing, plus reading their worker code. I did not inspect real messages.
3. **Shared browsers need our own sign-out step.** With SuprSend, a failed `reset()` call could leave the old user's push active, since the browser stays subscribed. We could call the browser's `unsubscribe()` ourselves after `reset()`. Novu [tells developers to remove tokens at logout](https://docs.novu.co/platform/integrations/push.md), [Knock leaves token removal to us](https://docs.knock.app/integrations/push/firebase.md), and Courier offers a [delete-token call](https://www.courier.com/docs/api-reference/device-tokens/delete-user-token.md).
4. **None of them blocks us from having one service worker of our own.**

## Email later

All four can send email through a provider account we supply and pay for: [Novu](https://docs.novu.co/platform/integrations/email.md), [Knock](https://docs.knock.app/integrations/email/overview.md), [Courier](https://www.courier.com/docs/integrations/email/overview.md) and [SuprSend](https://www.suprsend.com/pricing). We would also need a verified sending domain. Adding email raises the bill at Knock and SuprSend, which charge per channel. It does not at Novu or Courier.

## Preferences, grouping, retries and duplicates

|                                      | Novu                                                                                                                                                                                                          | Knock                                                                                                                                                                                         | Courier                                                                                                                                                                                                | SuprSend                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| **Per-user preferences**             | [Yes, with UI](https://docs.novu.co/platform/inbox/configuration/preferences.md), on Free                                                                                                                     | [Yes](https://docs.knock.app/preferences/overview.md), on Free                                                                                                                                | [Yes, by topic](https://www.courier.com/docs/recipients/preferences/overview.md). "Advanced" preferences need Enterprise                                                                               | Yes, but [Business plan only](https://www.suprsend.com/pricing)                                                        |
| **Grouping**                         | [Digest step](https://docs.novu.co/platform/workflow/add-and-configure-steps/configure-action-steps/digest.md), up to [24 hours on Free, 7 days on Pro](https://docs.novu.co/platform/developer/limits.md)    | [Batch step](https://docs.knock.app/designing-workflows/batch-function.md) on every plan. Showing [over 10 items](https://docs.knock.app/manage-your-account/knock-plans.md) needs Enterprise | [Batch step](https://www.courier.com/docs/journeys/nodes/batch.md) up to 7 days, [on Free](https://www.courier.com/pricing)                                                                            | [Batch step](https://docs.suprsend.com/docs/batch.md), [Business plan only](https://www.suprsend.com/pricing)          |
| **Retries to push or email service** | [None: one attempt](https://docs.novu.co/platform/developer/delivery-retries.md)                                                                                                                              | [8 tries over 30 minutes](https://docs.knock.app/send-notifications/delivering-notifications.md)                                                                                              | [About 24 hours of retries](https://www.courier.com/docs/send/routing#timeouts) for provider errors, but [not for rejected messages](https://www.courier.com/docs/guides/debug-delivery#undeliverable) | [Backoff retries for FCM on Android](https://docs.suprsend.com/docs/androidpush-errors.md). Web push retries not found |
| **Duplicate protection**             | [Idempotency key, 24 hours, support must enable it](https://docs.novu.co/api-reference/idempotency.md). `transactionId` is a [weaker alternative](https://docs.novu.co/api-reference/events/trigger-event.md) | [Idempotency key, 24 hours](https://docs.knock.app/api-reference/overview/idempotent-requests.md)                                                                                             | [Idempotency key, 25 hours by default, up to 1 year](https://www.courier.com/docs/reference/api-overview#how-long-a-response-is-replayed)                                                              | [Idempotency key, 24 hours](https://docs.suprsend.com/reference/idempotent-requests.md)                                |

- These features start only once the provider accepts our request. If the provider is down, Cadence must queue and retry. The key windows above limit how late a safe retry can be.
- Novu's "message failed" alert is a webhook, and webhooks start at its [$250 Team plan](https://novu.co/pricing). On Free or Pro we would have to look for failures ourselves.

## Development and testing

|          | Environments                                                                                                                                                          | Counts toward the bill?                                                                     |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Novu     | [Development and Production](https://docs.novu.co/platform/developer/environments.md), more from Team                                                                 | [Yes, all environments](https://docs.novu.co/platform/account/billing)                      |
| Knock    | [Unlimited](https://knock.app/pricing)                                                                                                                                | Yes, except [sandboxed messages](https://docs.knock.app/manage-your-account/knock-plans.md) |
| Courier  | [Production and Test, up to 20](https://www.courier.com/docs/workspaces/environments.md)                                                                              | [Yes, including Test](https://www.courier.com/docs/workspaces/billing.md)                   |
| SuprSend | [Sandbox, Staging and Production](https://docs.suprsend.com/docs/workspaces.md), with a [test mode](https://docs.suprsend.com/docs/developer/test-mode.md) in Staging | Not verified                                                                                |

I found no offline emulator for any of them. Automated tests should fake the provider behind our own interface.

## Retention, region and deletion

|          | Feed history                                                                                                         | Region                                                                                                                                                            | Deleting a user                                                                                                                             |
| -------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Novu     | [30 days Free, 90 days Pro and Team](https://docs.novu.co/platform/developer/limits.md)                              | [US or EU on every plan](https://novu.co/pricing)                                                                                                                 | [Removes messages and preferences too](https://docs.novu.co/api-reference/subscribers/delete-a-subscriber.md)                               |
| Knock    | [Unlimited](https://knock.app/pricing). [Logs 30 days](https://docs.knock.app/manage-your-account/data-retention.md) | [US or EU on every plan](https://docs.knock.app/manage-your-account/data-residency.md), fixed at sign-up                                                          | [Removes all associated data](https://docs.knock.app/api-reference/users/delete.md)                                                         |
| Courier  | [1 year](https://www.courier.com/docs/in-app/how-the-inbox-behaves.md)                                               | US. [EU on paid plans only](https://www.courier.com/docs/security/data-residency.md)                                                                              | [Several calls](https://www.courier.com/docs/security/compliance.md): profile, tokens and preferences. Deleting past messages is not listed |
| SuprSend | Not found. Per-message [expiry is available](https://docs.suprsend.com/docs/in-app-inbox-template#expiry)            | Unclear: docs offer [EU residency](https://docs.suprsend.com/docs/security), but pricing lists [other regions under Enterprise](https://www.suprsend.com/pricing) | [Permanent delete call](https://docs.suprsend.com/reference/delete-user.md)                                                                 |

The map defines a Notification as "kept until they've seen it". Novu's 30 or 90 days could break that for someone who stays away longer.

Courier's sources disagree on log retention for Business: its [docs](https://www.courier.com/docs/monitor/logs) say 90 days and its [pricing page](https://www.courier.com/pricing) says 30.

## Cost

### Prices

|                                              | Unit                                             | Free                                                                        | Paid                                                                           |
| -------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [Novu](https://novu.co/pricing)              | One event for one person, any number of channels | 10,000, then [sending stops](https://docs.novu.co/platform/account/billing) | Pro $30 for 30,000, then $1.20 per 1,000                                       |
| [Knock](https://knock.app/pricing)           | One message on one channel                       | 10,000, not a hard cap                                                      | Starter $250 for 50,000, then $0.005 each                                      |
| [Courier](https://www.courier.com/pricing)   | One send to one person, any number of channels   | 10,000                                                                      | Business $0.005 for every send, including the first 10,000                     |
| [SuprSend](https://www.suprsend.com/pricing) | One message on one channel                       | 10,000, not a hard cap                                                      | Essentials $100 for 50,000, then $0.002. Business $250 for 50,000, then $0.005 |

### Assumptions

These volumes are guesses, because Cadence has no real figures yet.

- **Light:** 4 Notifications per person per month. **Normal:** 10.
- Every Notification goes to the feed, and half of them also go to push. That makes 1.5 channel messages per Notification.
- No email, no grouping, and no test traffic.
- Push goes through FCM at $0 for Novu, Knock and Courier.

| Case                 | Notifications (Novu, Courier units) | Channel messages (Knock, SuprSend units) |
| -------------------- | ----------------------------------: | ---------------------------------------: |
| 1,000 users, light   |                   1,000 × 4 = 4,000 |                      4,000 × 1.5 = 6,000 |
| 1,000 users, normal  |                 1,000 × 10 = 10,000 |                    10,000 × 1.5 = 15,000 |
| 10,000 users, light  |                 10,000 × 4 = 40,000 |                    40,000 × 1.5 = 60,000 |
| 10,000 users, normal |               10,000 × 10 = 100,000 |                  100,000 × 1.5 = 150,000 |

### Monthly cost

|                                                 | 1,000 light |             1,000 normal | 10,000 light | 10,000 normal |
| ----------------------------------------------- | ----------: | -----------------------: | -----------: | ------------: |
| Novu                                            |          $0 |   $0, exactly at the cap |          $42 |          $114 |
| Knock                                           |          $0 |                     $250 |         $300 |          $750 |
| Courier                                         |          $0 | $0, exactly at the limit |         $200 |          $500 |
| SuprSend Essentials, no grouping or preferences |  $0 on Free |                     $100 |         $120 |          $300 |
| SuprSend Business                               |        $250 |                     $250 |         $300 |          $750 |

Working for 10,000 users:

- **Novu:** light is $30 + 10 × $1.20 = $42. Normal is $30 + 70 × $1.20 = $114.
- **Knock:** light is $250 + 10,000 × $0.005 = $300. Normal is $250 + 100,000 × $0.005 = $750.
- **Courier:** light is 40,000 × $0.005 = $200. Normal is 100,000 × $0.005 = $500.
- **SuprSend Essentials:** light is $100 + 10,000 × $0.002 = $120. Normal is $100 + 100,000 × $0.002 = $300.
- **SuprSend Business:** light is $250 + 10,000 × $0.005 = $300. Normal is $250 + 100,000 × $0.005 = $750.

At 1,000 users on normal volume, any test traffic would push Novu and Courier past their free limit. The next step is $30 at Novu, or about $50 at Courier (10,000 × $0.005).

**If every Notification also goes by email**, normal volume at 10,000 users becomes 250,000 channel messages. Knock would cost $1,250, SuprSend Essentials $500 and SuprSend Business $1,250. Novu stays at $114 and Courier at $500. The email provider's own bill is extra.

**Grouping changes the bill differently.** Novu [charges for every event put into a group](https://docs.novu.co/platform/concepts/trigger#how-events-are-billed). Courier says [batching lowers the send count](https://www.courier.com/docs/workspaces/billing#counting-sends). Knock and SuprSend bill messages, so one grouped message counts once per channel.

## Shortlist and what separates it

|              | Strongest reasons for                                                                                        | Strongest reasons against                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Novu**     | Lowest cost at scale. Preferences and grouping on Free. Open source, so self-hosting is a way out            | No push or email retries. Short feed history. Support must enable full duplicate protection. Free sending stops at the cap. Free allows only [5 workflows](https://novu.co/pricing) |
| **Knock**    | Unlimited feed history. Clear retries and duplicate protection. EU region and unlimited environments on Free | $250 a month as soon as the free tier is outgrown. Push counts as a separate message                                                                                                |
| **Courier**  | Longest retries and duplicate window. 1-year history. No fixed monthly fee. Extra channels cost nothing      | EU needs a paid plan. No browser push guide. Deleting a user takes several calls                                                                                                    |
| **SuprSend** | Sends browser push itself, with the least code from us                                                       | Grouping and preferences cost $250 a month. Push keys stay with SuprSend. Feed history and region unclear                                                                           |

Questions that should settle it:

1. Is writing the browser push code acceptable? If not, SuprSend is the only one of the four that provides it.
2. How long must an unseen Notification last? If longer than 90 days, Novu does not fit without a custom plan.
3. Must personal data stay in the EU from the start? If so, Novu or Knock can do it for free.
4. Are preferences and grouping needed at launch? If so, SuprSend starts at $250.

## Not verified

- SDK behaviour in a real React Router 8 app, including server rendering and hydration.
- Real browser push delivery through any provider, and the exact push messages sent.
- Whether Firebase, OneSignal or SuprSend support can export a private VAPID key on request.
- SuprSend's feed retention, web push retries, EU availability below Enterprise, and whether test messages are billed.
- Courier's inbox branding, what happens at 10,001 free sends with no card, and deletion of past messages.
- Whether a new Novu account gets subscriber tokens and idempotency straight away.
