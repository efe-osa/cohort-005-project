<div align="center">
<a href="https://www.aihero.dev/cohorts/software-factories-for-real-engineers-xdy1m">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://res.cloudinary.com/total-typescript/image/upload/v1786022423/github-project-header-dark_2x.png" />
    <source media="(prefers-color-scheme: light)" srcset="https://res.cloudinary.com/total-typescript/image/upload/v1786022424/github-project-header-light_2x.png" />
    <img src="https://res.cloudinary.com/total-typescript/image/upload/v1786022424/github-project-header-light_2x.png" width="421" height="102" />
    </picture>
</a>
</div>
<br/>

> The exercise repo for [Software Factories for Real Engineers](https://www.aihero.dev/cohorts/software-factories-for-real-engineers-xdy1m) (Cohort 005), a cohort-based course from Matt Pocock on building a software factory: agents that explore, implement and review your code, with the checks and feedback loops that keep them honest.

This is a full-stack course platform (think a mini Udemy) built with React Router, TypeScript, SQLite, and Drizzle ORM. It's the same codebase you met in the AI Coding Crash Course. Throughout this course, you'll put the brakes on first (review, automated checks, feedback loops), then build a factory that runs your agent in GitHub Actions.

Any coding agent that runs in a terminal and uses skills will work. Claude Code is the one used in the videos.

## Before You Start

**The [AI Coding Crash Course](https://www.aihero.dev/workshops/ai-coding-crash-course) is a prerequisite.** This course assumes you've done it, and builds directly on its ideas: context, `AGENTS.md`, skills, grilling, specs and tickets. If a lesson says "as we know from the crash course", that's where to look.

### Choosing Your Plan And Model

This course is written for Opus-level models. Budget for it:

- **$100/month is the practical minimum.** The Crash Course said a $20 plan was just enough; that advice doesn't hold here. You'll spend tokens freely while prototyping, and the factory adds its own usage on top.
- **The factory runs Opus on your subscription.** The GitHub Actions workflows run Claude Code with a token generated from your own Claude subscription.
- **Not using Claude?** Codex, OpenCode, Pi and other agents can't use a ChatGPT-style login inside CI. To run the factory with them, you'll need a provider API key, billed per token. GitHub Copilot is the exception: it runs on a Copilot plan, with a fine-grained personal access token that has the "Copilot Requests" permission, saved as the `COPILOT_GITHUB_TOKEN` secret. Its model is `claude-opus-5.5`, which needs Copilot Pro+, Max, Business or Enterprise; on another plan, pick a model your plan includes, such as `claude-sonnet-4.5`.

### Prerequisites

- [Node.js](https://nodejs.org/) v22.22 or later (ships with npm v10+). `.nvmrc` has the version we use, so `nvm install` gets it. This repo uses **npm**, not pnpm.
- [git](https://git-scm.com/)
- A GitHub account and the [GitHub CLI](https://cli.github.com/) (`gh`), logged in: run `gh auth status` to check, or `gh auth login` to sign in
- [jq](https://jqlang.org/download/), which some of the course scripts need
- A coding agent, installed and logged in (see the Crash Course)
- **On Windows, use [WSL](https://learn.microsoft.com/en-us/windows/wsl/install).** The course runs bash scripts, and `.claude/skills` is a symlink that a plain Windows checkout can break. Clone the repo inside WSL, not onto your Windows drive.

Quick check:

```bash
node --version   # v22.22 or later
git --version
gh auth status
jq --version
```

## Getting Started

```bash
# 1. Clone the course repo
git clone https://github.com/ai-hero-dev/cohort-005-project.git
cd cohort-005-project

# 2. Fork it into your own GitHub repo
npx ai-hero-cli fork

# 3. Install dependencies
npm install

# 4. Run database migrations and seed data
npm run db:migrate
npm run db:seed

# 5. Start the dev server
npm run dev
```

The app will be running at `http://localhost:5173`. Use the floating DevUI panel to switch between users. It exists only in development.

### What `fork` does

`npx ai-hero-cli fork` turns your clone into your own repo:

- It replaces the folder's git history with a single fresh commit on `main`.
- It creates a new **public** GitHub repo on your account and pushes to it as `origin`.

It needs to be public: GitHub Actions minutes are free on public repos, and the factory runs there. Your issues live on your repo too, so the agent's backlog is yours, never the course repo's.

### Signing Up Later

You don't need these yet, but you'll be asked for them along the way. Both have a free option:

- **[Knock](https://knock.app/)**, a free Developer account, when you build notifications. Its keys go in `.env`, which is gitignored.
- **[tldraw](https://www.tldraw.com/)**, for whiteboarding your tasks. Any drawing app will do.

## Scripts

| Command                      | Description                                  |
| ---------------------------- | -------------------------------------------- |
| `npm run dev`                | Start the development server                 |
| `npm run build`              | Build for production                         |
| `npm run test`               | Run tests with Vitest                        |
| `npm run test:watch`         | Run tests in watch mode                      |
| `npm run typecheck`          | Type-check the project                       |
| `npm run db:generate`        | Generate a migration from the schema         |
| `npm run db:migrate`         | Run database migrations                      |
| `npm run db:seed`            | Reseed the database (drops and recreates it) |
| `npm run push:keys`          | Make a pair of keys for push                 |
| `npm run knock:push`         | Send the Knock workflows to Development      |
| `npm run knock:promote`      | Promote them from Development to Production  |
| `npm run knock:check`        | Check that Knock still behaves as we expect  |
| `npm run notifications`      | List, resend or dismiss failed events        |
| `npm run notifications:clean-up <email>` | Delete someone's Notification data |
| `npm run reset <slug>`       | Reset your repo to a lesson checkpoint       |
| `npm run cherry-pick <slug>` | Cherry-pick a lesson's solution              |
| `npm run pull`               | Merge the course repo's latest `main` in     |

## Notifications

[Knock](https://knock.app/) stores the feed behind the bell. Without its keys the app still runs in development, but the feed says "Notifications aren't set up here" and events are logged and never sent. Production refuses to start without them.

To set it up, copy `.env.example` to `.env` and fill it in, then restart the dev server. The Knock account must be in the **EU** region, with an in-app feed channel whose key is `in-app`.

### Refund emails

Knock sends the three refund emails through a [Resend](https://resend.com/) channel, whose key must be `resend`. Create it in Knock's dashboard under **Channels and sources**, and give each environment its Resend API key and sender address there.

Only the addresses in `REFUND_EMAIL_ADDRESSES` get real emails. Any other email is logged and never leaves Cadence, and production's log leaves out what it said. Until Cadence has a domain, Resend delivers only to the address of the Resend account's owner, from `onboarding@resend.dev`. Production also needs `APP_URL`, which must start with `https://`; `.env.example` explains it.

Every 5 minutes the server asks Knock which emails weren't delivered. The refund review screen shows "Email not delivered" on those requests, and on any whose email Knock never accepted. Knock hears about bounces only through Resend's webhook. Once Cadence has a domain and it is verified in Resend, turn it on for each environment:

1. In Knock's dashboard, open **Channels and sources**, then the Resend channel. Under **Environment configurations**, expand the environment, turn on **Incoming webhook**, copy the **Webhook URL**, and save.
2. In Resend's dashboard, open **Webhooks** and click **Add Endpoint**. Paste the URL, select `email.delivered`, `email.bounced`, `email.suppressed` and `email.complained`, and save.
3. Check that the endpoint shows as Active. Then make a Refund Request as a user whose address is `bounced@resend.dev`, with that address in `REFUND_EMAIL_ADDRESSES`. "Email not delivered" should appear on it within about 5 minutes of the bounce.

### Developer alerts

In production the server emails the developer through Resend, not Knock, and logs the same text. Elsewhere it only logs it. Alerts hold event ids and types, never names, addresses, amounts or reasons.

| Alert | When |
| --- | --- |
| Stuck for an hour | Once per outage |
| Knock is refusing something | At once, then not again until it has worked. Events are still retried. |
| Given up on | Once nothing is left to give up on, or a day after the first |
| Refund email not delivered | When found, at most once a day |
| A push service is rejecting our pushes | At once, then not again until it has taken one |
| No push has got through for an hour | Once per outage |

To set it up, create an API key with **Sending access** in Resend, and on the production server set it as `RESEND_API_KEY` and your address as `ALERT_EMAIL_ADDRESS`. Until Cadence has a domain, that must be the Resend account's own address. With a domain, set `ALERT_EMAIL_FROM` too, such as `Cadence <alerts@your-domain>`.

If Resend doesn't take an alert, the server retries it for 24 hours. If the whole server is down, no alert goes out.

### Push

Cadence sends push itself, to browsers on desktop and Android. It needs a pair of VAPID keys. Without them push is off in development, where Settings says it isn't set up, and production refuses to start, as it does if the two keys don't belong together.

1. `npm run push:keys` prints a pair. It saves nothing.
2. Put both lines in `.env`, then restart the server.
3. Turn push on in **Settings**, under Notifications.

Make a separate pair for each environment, and back up production's in a password manager. Change them only if the private key leaks or is lost: a browser that subscribed with the old key gets no more push until its person's next visit.

Push belongs to one person in one browser. It stops there when they sign out or someone else signs in, and comes back when they return, unless they turned it off.

In Settings, everyone sees a switch for each type of push they could get, and nobody is pushed a type whose switch they don't see. The two for teaching, New discussions and Course status changes, are for instructors and for anyone else who owns a course, whatever their role.

Cadence offers push after someone starts a Discussion or makes a Refund Request, and under the bell for instructors, anyone else who owns a course, and Platform Admins. After "Not now" it waits 30 days and asks once more. It never asks again in a browser where they chose "Block" or turned push off.

A push that a service doesn't take is tried again for up to 24 hours. The developer is alerted if a service rejects our keys or the push itself, or if no push has got through for an hour.

Push works only over HTTPS or on `localhost`. The push services are given `APP_URL` as the address to contact about problems, or this repo's address if that isn't `https`.

### Changing the workflows

The workflows live in `knock/`. Never edit them in Knock's dashboard. After changing one:

1. Log in once with `npx @knocklabs/cli@1.8.3 login`.
2. `npm run knock:push` sends them to Development.
3. Try them there, and run `npm run knock:check`. Run that check before updating Knock's SDK too. It sends a few made-up Notifications to whichever environment the key in `.env` belongs to, so use the Development key. It ends by deleting the person it made up, which can take Knock 10 minutes.
4. `npm run knock:promote` promotes them to Production. Do this **before** deploying the code that needs them. It promotes everything committed in Development.

### Failed events

If Knock doesn't accept an event, the server retries it for 24 hours, then gives up and logs it. To repair one, run these on the server, in the folder that holds `data.db`. The server can stay up.

- `npm run notifications list` shows the events that failed.
- `npm run notifications resend <id>` looks for the event in Knock and sends it only if it isn't there. Either way, the server then sends its pushes, unless they are too old by now.
- `npm run notifications dismiss <id>` deletes it without sending it.

A failed refund email is handed back to the server, which sends it. Knock can look up an email for only 30 days, so an older one might have been sent already. The command says so and does nothing, unless you add `--force`: `npm run notifications -- resend <id> --force`.

A failed event leaves the list once it is resent or dismissed, or 90 days after it was first tried.

### When an account goes

Just before deleting someone's account, run this on the server, in the folder that holds `data.db`. The server can stay up.

```bash
npm run notifications:clean-up <email>
```

It can't be undone. In Cadence it deletes at once their push subscriptions, browser records, push choices and the events meant only for them. The server then deletes their feed and address at Knock, retrying until that works, and does it again 24 hours later, because a late event could bring them back. Notifications to other people about what they did stay, and say "Someone" once the account is gone.

Running it again is safe, and starts the 24 hours again. If the account stays, new Notifications are saved for it as before. An account deletion feature should call `deleteNotificationData` in its own transaction, before it deletes the user.

## Course Structure

The course works through this codebase in eight sections:

1. **Before We Start**: Repo setup, choosing a model, the [Discord](https://www.aihero.dev/discord), office hours, and how to take the course.
2. **Domain Language**: Giving you and your agent a shared vocabulary.
3. **Wayfinder**: Charting a map of the work before you build it.
4. **Review**: Reviewing what your agent produces.
5. **Codebase Design**: Shaping the codebase so agents can work in it.
6. **Feedback Loops**: Automated checks that catch mistakes before you do.
7. **Software Factory Part One**: Running your agent in GitHub Actions.
8. **Software Factory Part Two**: Choosing the infrastructure your factory runs on, and designing the jobs you want it to do.

## Navigating Lessons

Each lesson that involves code has a checkpoint commit on the `live-run-through` branch, addressed by its **slug**. To jump to any point:

```bash
# Reset to a lesson's checkpoint (run with no slug to pick from a list)
npm run reset <slug>

# Cherry-pick a lesson's solution if you want to skip ahead
npm run cherry-pick <slug>
```

`reset` is destructive: it discards your commits and uncommitted changes that aren't in the checkpoint. It asks before it does, but commit or branch anything you want to keep first. `npm run reset main` takes you back to the starting point.

After a reset or cherry-pick, the code may need a different database or new dependencies. If in doubt, run all three:

```bash
npm install         # if package-lock.json changed
npm run db:migrate  # if the schema changed
npm run db:seed     # if the seed data changed
```

Your `.env` is gitignored, so it survives a reset.

## Troubleshooting

### "Could not locate the bindings file"

better-sqlite3's native binding was never built. This usually means `ignore-scripts=true` is set in your own npm config, so `npm install` skipped its install script. Rebuild it:

```bash
npm rebuild better-sqlite3 --ignore-scripts=false
```

## Tech Stack

- **Framework:** [React Router](https://reactrouter.com/) v8 with SSR
- **Language:** TypeScript 5.9
- **Database:** SQLite via [Drizzle ORM](https://orm.drizzle.team/)
- **Styling:** Tailwind CSS 4 + [shadcn/ui](https://ui.shadcn.com/)
- **Testing:** [Vitest](https://vitest.dev/)
- **Build:** [Vite](https://vite.dev/) 7

## License

This repository is for students of [Software Factories for Real Engineers](https://www.aihero.dev/cohorts/software-factories-for-real-engineers-xdy1m). All rights reserved.
