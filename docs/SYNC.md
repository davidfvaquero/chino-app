# Sync between devices (optional)

Sync is **optional and off by default**. With `src/sync/config.js` empty the app
never makes a single sync request: everything lives in the browser
(IndexedDB/localStorage) exactly as before, and `#/extras/account` only says
*"Sync is not configured"*. Nothing below is needed to use the app.

When you do turn it on, the app copies four stores to the server — `srs`
(review cards), `progress`, `gamification` and `settings` — and merges them
between devices. The local-only `meta` store (session token, sync bookkeeping)
never leaves the device. **No encryption**: the server sees your study data in
plain text, protected only by your login and Row Level Security. Encrypting the
blobs is out of scope for now.

## Which free backend?

| | Supabase (free plan) | PocketBase self-hosted + Tailscale Funnel | Firebase (Spark) |
| --- | --- | --- | --- |
| Cost | $0 | $0 (software) + your homelab electricity | $0 |
| Always on | Pauses after **7 days of inactivity** (manual resume) | Yes, if the homelab is up 24/7 | Yes |
| Login without a server of our own | Email **+ password**, built in (no email is sent with "Confirm email" off) | Email/password + OTP, built in | Email/password + OAuth; email links need extra setup |
| Data access rules | Postgres **Row Level Security** (SQL policies) | Collection API rules (per-collection JS filters) | Firestore **security rules** (per-document expressions) |
| Client integration | Plain REST + Auth over `fetch` — no SDK needed | Plain REST over `fetch` — no SDK needed | SDK is effectively required (gRPC/WebChannel); REST exists but is awkward |
| Free quota | 2 active projects, 500 MB DB, 1 GB files, 5 GB egress, 50k monthly users | Your disk (SQLite file, a few MB here) | 1 GiB stored, 50k reads/day, 20k writes/day, 20k deletes/day, 10 GiB egress/month |
| Moving parts we own | None | Server, TLS, backups, uptime, exposure | None |
| Offline-first fit | Good: it is just a REST endpoint | Good | Workable but heaviest for our size |

### Recommendation: **Supabase**

- It is the only option where we **own no server** and still get real
  per-user access control (RLS) plus built-in email/password accounts — and it
  talks plain `fetch`, which is exactly what this zero-dependency PWA wants (no
  SDK to bundle, no build step change).
- PocketBase is excellent and cheaper on paper, but it only works while the
  homelab is reachable. Exposing it publicly means **Tailscale Funnel**, i.e.
  the study data of anyone using the app flows through the homelab, and we
  become responsible for TLS, updates, backups and uptime. That is a lot of
  new operational surface for a personal app.
- Firebase is the most "managed", but its client story is the Firebase SDK and
  its security model (security rules + document reads billed per read) fits an
  offline-first sync of whole stores less naturally than one SQL table.

### Free-plan limits and risks (Supabase)

- **Pausing is the real risk.** A free project is paused after **7 days of
  low activity** (a few database queries a day are enough) and must be resumed
  by hand from the dashboard (*Resume project*). Supabase emails the owner about
  a week before pausing and again once paused. A paused project keeps its data
  and its configuration, and can be restored for **up to 1 year** after the
  pause; restoring takes a few minutes. **A daily cron in the homelab already
  queries the project once a day** to keep it active — if it ever fails, resume
  the project in the Supabase dashboard, wait for it to come back, and sync
  works again with no changes in the app (the device copy is never lost while
  the server is down; the Account screen says *the server is not responding*).
- 2 active projects, **500 MB** database (this app uses a few MB at most),
  5 GB egress/month, 1 GB file storage, 50k monthly active users.
- The built-in email sender is **rate-limited to a few messages per hour** and
  is meant for testing, not production. We do not send any email at all (see
  *Limitaciones*), so this only matters if you turn email links back on.
- No automated backups on the free plan — but the device copy is the source of
  truth and the server copy can be re-pushed at any time.

## Limitaciones

- **The recommended mode is Google only: Email provider off.** With no SMTP
  nobody has to prove an address, so an open password signup lets anyone
  register somebody else's email and later capture their Google sign-in. Hiding
  the form is not enough — the publishable key is public, so
  `POST /auth/v1/signup` from outside the app still works while the provider is
  on; only the dashboard switch closes it.
  **The app follows that switch.** The entry screen and `#/extras/account` ask
  the public `GET /auth/v1/settings` once per browser session (4 s timeout,
  silent failure) and read `external.email` / `external.google`: with Email off
  the email form, its modes and the *"if you forget your password"* note are
  not drawn (Google and *Continue without an account* only), and with Google off
  its button is hidden. If the server cannot be asked, the static list in
  `src/sync/providers.js` decides. To bring the password back, in this order:
  set up SMTP, turn **Confirm email** on (Authentication → Emails), turn the
  **Email** provider on.
- **Email is not verified, and the recommended mode leaves only Google.**
  "Confirm email" is **off**, but with the Email provider disabled the only way
  in is Google, whose addresses Google has already verified, so nobody can
  pre-register `tu@gmail.com`. If Email is turned back on: **Confirm email on,
  with SMTP** first (Supabase → Authentication → Emails), then the password
  provider. The app already handles the "Confirm email" answer
  (`account.errorConfirmEmail`, signup does not pretend to be signed in) and
  shows the form again as soon as the server reports `"email":true`. These
  settings live in the Supabase dashboard, not in this repo: applying them is
  an ops step (see `docs/PENDIENTES-thermo.md`).
- **Supabase rate limits.** Signup/sign-in calls are rate-limited per project
  and per IP (`over_request_rate_limit`, HTTP 429). The screen says so; just
  wait a moment.
- **Pausing again.** A free project pauses after 7 days without activity (a few
  database queries a day prevent it); it can be restored from the dashboard for
  up to **1 year** after the pause. The homelab cron queries it once a day so it
  stays awake; while it is down the app keeps working offline and the Account
  screen warns that the server is not responding.

## Recommended mode: Google only, and how to check it

**Email off, Google on.** The app reads the live settings, so the screen follows
the dashboard with no redeploy:

| Server says | Entry screen and Account show |
| --- | --- |
| `"email":false`, `"google":true` | **Continue with Google** + *Continue without an account*. No email form, no «or», no password-recovery note. |
| `"email":true` | Google + the email form (only recommended with SMTP and *Confirm email* on). |
| `"google":false` | No Google button. |
| no answer (offline, timeout, error) | The static list in `src/sync/providers.js` (today: both). Nothing is blocked. |

The question is `GET /auth/v1/settings` with the public key only, asked **once
per browser session**, with a 4 s timeout: it never delays the screen (a
skeleton holds the provider area) and a failed request is silent. To check it
from a terminal, using the project URL and the publishable key from
`src/sync/config.js`:

```sh
curl -s "$URL/auth/v1/settings" -H "apikey: $PUBLISHABLE_KEY" | grep -E '"(email|google)"'
```

The recommended answer is `"email":false` and `"google":true`. `"email":true`
means the pre-registration risk is still open on the server (see
*Limitaciones*) even though the app will show the form again.

## Setup steps for David

Nothing here puts a secret in the repo. Only the **Project URL** and the
**`anon` public key** end up in `src/sync/config.js`; both are public by design
(they ship in the browser bundle) and the data is protected by RLS, not by
hiding them. **Never** copy the `service_role` key — it bypasses RLS.

1. Create a free account at <https://supabase.com> and click **New project**.
2. Pick an organization, a project name (e.g. `chino-sync`), a region close to
   you, and a database password. **Save that password in your password manager**
   — the app never needs it, so it must not go into the repo or into chat.
3. Wait for provisioning, then open **SQL Editor**, paste the whole of
   `deploy/supabase-schema.sql` and click **Run**. It creates the
   `sync_blobs` table and turns on Row Level Security.
4. Open **Authentication → Sign In / Providers → Email** and set **Email** to
   **disabled**. **This is the recommended mode: Google only.** It is not
   cosmetic: the publishable key ships inside the app,
   so leaving Email on lets anyone `POST /auth/v1/signup` with somebody else's
   address — with "Confirm email" off nothing proves the address is theirs, and
   the later Google sign-in is captured by that account. With Email off the
   server refuses `/signup` and `grant_type=password`, and Google keeps working;
   leave **Allow new users to sign up** enabled (it gates new Google users too).
   Nothing to edit in *Email Templates*: no email is ever sent. Do **not** turn
   Email back on without SMTP (see *Limitaciones*). To check it, with the
   project URL and the public key:

   ```sh
   curl -s "$URL/auth/v1/settings" -H "apikey: $PUBLISHABLE_KEY" | grep '"email"'
   ```

   It must print `"email":false`.
5. Open **Authentication → URL Configuration** and set **Site URL** to where the
   app is served, e.g. `https://<your-user>.github.io/chino-app/`.
6. Open **Project Settings → API**, copy **Project URL** and the **publishable**
   key (`sb_publishable_...`; the legacy `anon` JWT works too) and paste them
   into `src/sync/config.js`:

   ```js
   export const SUPABASE_URL = 'https://<project-ref>.supabase.co';
   export const ANON_KEY = 'sb_publishable_...';
   ```

   The key only ever travels in the `apikey` header — it is public, not a JWT,
   and is never used as `Authorization: Bearer` (that header carries your
   session token once you are signed in).

7. Rebuild/redeploy. Open `#/extras/account` (or the entry gate) and tap
   **Continuar con Google / Continue with Google**; on the other device use the
   same Google account. Both devices then share the same data. With Email off
   the password form is not drawn (see *Limitaciones*); turn Email on and it
   comes back on the next visit.

To turn sync off again, empty the two constants and redeploy; the app goes back
to being fully local (the server copy is untouched until you delete it from the
Account screen).

## Sign-in gate (app entry)

With sync configured, the app opens on a full-screen sign-in screen (no tab
bar) whenever there is **no saved session**. It shows the app name, the
**Continuar con Google / Continue with Google** button and a full-width
**Continue without an account** button. While the server is being asked which
providers it has, a small skeleton holds the provider area, so the email form
can never flash and then disappear. With Email off (the recommended mode) the
form is never drawn: Google and the guest link only.

- **Continue without an account** stores `meta.guest = true` and opens the app
  in local-only mode: that choice is remembered, so the gate is not shown on
  every start. `#/extras/account` keeps offering create account / sign in; when
  the user signs in later, the local progress is merged with the server by the
  normal pull-merge-push, so nothing is lost. Without a session no local write is
  queued (`sync.attach()` only runs with a session, and a leftover queue from a
  signed-out device is emptied at boot — queue entries could never be sent and
  the full local state is pushed anyway).
- **Sign out** clears the session *and* the guest choice, so the gate appears
  again on the next start.
- With `src/sync/config.js` empty the gate never appears and nothing calls
  `fetch` (the app starts exactly as before).

The providers live in one place, `src/sync/providers.js`
(`[{id:'password', kind:'form', enabled:true}, {id:'google', kind:'oauth',
enabled:true, …}]`), narrowed at runtime by
`src/auth/providers-settings.js` with the server's answer. The gate paints one
button per enabled OAuth provider (separated by an "or" when an email form
follows) and the email form only when the `password` provider is still enabled
after the server's answer. With `"email":false` there is no form at all; with
the server unreachable the static list is painted unchanged.

A saved **email** session whose renewal is refused (for example, because Email
was turned off in the dashboard) is treated as expired: the gate comes back with
**Continue with Google**, and the local progress — which never left the device —
is merged as usual on the next sign-in.

### Activar Google (ya hecho; pasos por si hay que rehacerlo)

The OAuth code is live. Steps it was turned on with (and what to repeat on a
new Supabase project):

1. In <https://console.cloud.google.com> create (or pick) a project, then
   **APIs & Services → OAuth consent screen**: External, app name, your email,
   save. Publishing status can stay *Testing* with your own account as a test
   user.
2. **APIs & Services → Credentials → Create credentials → OAuth client ID →
   Web application**. Add the **Authorized redirect URIs** Supabase tells you
   to use: `https://<project-ref>.supabase.co/auth/v1/callback`. Add the app URL
   as **Authorized JavaScript origin** (`https://<your-user>.github.io` or
   `http://localhost:<port>` while developing). Copy the **Client ID** and
   **Client secret**.
3. In Supabase: **Authentication → Sign In / Providers → Google**, enable it,
   paste Client ID + Client secret, save. In **Authentication → URL
   Configuration**, add the app URL (with its path) to **Redirect URLs**, e.g.
   `https://<your-user>.github.io/chino-app/` and
   `http://localhost:<port>/`.
4. `src/sync/providers.js` has the Google entry at `enabled: true`, so the
   build shows **Continue with Google** on the entry screen. Setting it back
   to `false` hides the button without touching the screen.
5. How the return is handled: the app routes live in the hash (`#/home`), so
   `src/sync/providers.js` parses the URL **before** `router.start()`. A hash
   that does not start with `/` and carries `access_token` (implicit flow) or a
   `?code=` query is treated as the OAuth return, never as a route: the session
   is saved (`sync.adoptSession` / `sync.exchangeOAuthCode`) and the URL is
   cleaned back to `#/home`. The PKCE `?code=` path also needs the
   `code_verifier` in `meta.oauthVerifier`, which a future PKCE-enabled provider
   must store before redirecting; the default implicit flow returns the tokens
   in the hash and needs nothing extra.

## How the sync behaves

- **One owner per job.** `src/auth/session.js` is the only place that reads or
  writes the saved session (sign in, refresh, sign out, "is it still alive?");
  `src/sync/transport.js` does the authenticated request with one shared
  renewal; `src/sync/client.js` is the engine (queue + pull/push); the entry
  screen only asks `session.live()`.
- **Attach on boot, pull-merge-push on open.** `main.js` calls `sync.attach()`
  only when the config is filled (sync off = zero requests), so every local
  write to a synced store is queued. On open the client **pulls first, merges,
  then pushes** (`syncNow`); only one sync runs at a time (boot + debounce +
  background + button collapse into one run plus, at most, one repeat).
- **Only what changed is uploaded.** The queue holds the ids of the keys with an
  unsynced local change (no values); the push sends those keys plus the ones
  this device never uploaded. A device holding an old copy never re-uploads
  rows it did not touch, which both protects the newer work and saves mobile
  data. The pull asks for pages of 1000 with `order`/`limit`/`offset`, because
  Supabase returns at most `max_rows` per request.
- **A fresh local edit wins its key.** The key is in the queue, so the merge
  keeps the local value whatever the two clocks say (a device whose clock runs
  behind no longer loses today's edit). If the server refuses a row because it
  stores a later stamp, the client leaves it queued: the next pull merges both
  copies and the next push sends the merged winner, so neither device's work
  is overwritten. After every pull, any key whose winning value differs from
  the server row is queued for upload.
- **Offline is safe.** A failed request never throws: the change stays in the
  local queue and is sent on the next **Sync now**. A `401` is retried once
  with `POST /auth/v1/token?grant_type=refresh_token` before giving up.
- **Per-record deterministic merge** (`src/sync/merge.js`, pure and
  unit-tested): the winner is the **newest `updated_at`**. Review cards (`srs`)
  first compare the number of reviews, so a device with a skewed clock cannot
  wipe out real study work; equal reviews fall back to `updated_at`. On an
  exact timestamp tie the winner is chosen from the **value itself** (and a
  tombstone always beats a live value), so `merge(a,b)` and `merge(b,a)` agree:
  two devices editing in the same millisecond converge instead of keeping their
  own copy.
- **Deletions are tombstones.** `storage.remove()` fires the same write hook as
  `set()` with `deleted: true`; the client records a tombstone
  (`value = null, deleted = true`) and pushes it like any other write. A pull
  that sees a winning tombstone removes the local key, and a later sync cannot
  resurrect it. A genuinely newer edit still beats an older delete (that is a
  deliberate edit, not a resurrection loop).
- **Two tabs are one device.** `syncState` lives in `meta` and two tabs share
  it, so every read-modify-write runs under
  `navigator.locks.request('chino-sync-state')` (when the browser has Web
  Locks): an enqueue in one tab can no longer be saved over by the other, which
  used to drop a change that then never reached the server.
- **Idempotent.** Pushing is an upsert on `(user_id, store, key)`; syncing twice
  changes nothing and creates no duplicate rows.
- **Nothing secret is uploaded.** Only the four synced stores (`srs`,
  `progress`, `gamification`, `settings`) are collected; the `meta` store —
  OpenRouter key and the sync session/bookkeeping — never leaves the device.
  The backup export already lists those keys as private; the convergence test
  asserts it.
- **Delete my data from the server** removes every row you own (RLS scopes the
  delete to you) and then **signs out**: without that, the next sync put it all
  back seconds later. The copy on the device stays, and another device still
  signed in does upload it again: after every pull, a stamped key the server no
  longer has is queued, so a fresh device receives the data too.
- **Restoring a backup while signed in** is only mixed: the server keeps the
  card with more reviews, so a "replace" restore comes back half done. The
  restore screen warns and asks to sign out first (a full account-wide restore
  is still pending, see `docs/PENDIENTES-thermo.md`).

## Protocol: final schema for your Supabase project

The client needs one table plus a trigger that keeps the newer row and caps a
clock that runs ahead. **Copy `deploy/supabase-schema.sql` as-is** into the SQL
Editor: it is the only copy to keep in sync (it used to be duplicated here and
the copy drifted). Summary of what it creates:

- `sync_blobs(user_id, store, key, value jsonb, updated_at, deleted)` with
  `primary key (user_id, store, key)` and `user_id default auth.uid()`.
- Row Level Security: one `for all` policy on `auth.uid() = user_id`.
- `sync_blobs_keep_newer` trigger on insert **and** update: caps
  `updated_at` at `now() + 5 minutes` and, on an update, keeps the row with the
  newer stamp.


Rows are upserted (`Prefer: resolution=merge-duplicates`) and `user_id` is
never sent: the column default fills it from the JWT, so RLS keeps every user
inside their own rows. The client merges locally before pushing, and the
`sync_blobs_keep_newer` trigger makes the server keep the newest row on a
conflict, so the client never has to reason about another device's writes.
