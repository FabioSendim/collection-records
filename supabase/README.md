# Private collection setup

The hosted app reads the private collection from Supabase. Only the configured
owner can view, publish or change it. Local `file://` HTML backups remain offline
and editable without sign-in.

## Making an existing collection private

Run the updated [setup.sql](./setup.sql) in the Supabase SQL Editor, then deploy
the updated app through Netlify's Git build. The SQL removes anonymous read
permissions and replaces the old public-read policies with owner-only policies
for both collection metadata and artwork. Deploying the HTML alone is not
sufficient to protect direct database requests.

Signed-out visitors see a sign-in screen; no collection or artwork is requested
until the owner session is verified. Sign-out returns to that screen.
Previously downloaded copies, browser caches, offline backups and old deployments
cannot be revoked by this change and must be kept private.

Deploy this update after rerunning [setup.sql](./setup.sql), which adds the
transactional `restore_collection` RPC. Hosted HTML restores replace the collection
and any included wishlist, favourites, journal and purchase prices in one transaction. A validation
failure or version conflict rolls back every replacement. Artwork is uploaded
first; unused uploads can remain after a failed restore. Lost responses are verified against
all restored categories; pending restores retain their original collection and
transaction data for retry. Editing is blocked until that restore is resolved.

Discogs, album summaries, Discovery submission/polling and the background worker
verify the owner bearer token with Supabase before doing work. The browser attaches
the token to every helper request, including image previews; tokens are not put
in image URLs or stored in Discovery jobs. The server authentication configuration
in `netlify/lib/owner-auth.js` must match the app and SQL owner configuration.

### Server deadlines and quotas

Run the complete updated [setup.sql](./setup.sql) before deploying. Owner-only
`consume_collection_quota` atomically checks shared counters in Supabase, so caps
apply across tabs, devices and function instances; restarting a function cannot
reset them. Quota counters are not included in collection backups.

| Service | Per minute | Per UTC day |
| --- | ---: | ---: |
| Discogs API, including summary metadata lookups | 45 | 5,000 |
| External image proxy | 120 | 5,000 |
| AI summaries and Discovery submissions combined | 10 | 200 |

Each accepted attempt counts even if the upstream request or Discovery queueing
fails. Invalid requests and configuration checks do not consume quota. Discovery
reserves one AI attempt at submission; its claimed worker does not count it again.
Existing queued jobs without a reservation are checked before generation.
Caps use fixed calendar-minute and UTC-day windows, not rolling intervals.
They limit requests, not token charges; configure provider billing budgets too.

Quota denial returns HTTP 429 with an explicit retry time and `Retry-After`.
Unavailable or malformed quota storage fails closed with HTTP 503, before calling
the provider. Optional Discogs summary enrichment may fail with a logged warning
and use existing metadata, but the AI quota must always succeed.
Upstream 429 responses retain their retry headers.

Authentication has a 10-second deadline and quota checks have 5 seconds.
Discogs API reads have 10 seconds, image downloads 15 seconds, and summary work
has one shared 45-second deadline after authentication, including metadata and
response-body reads. Summary metadata calls are additionally limited to 8 seconds
for a release and 4 seconds for its master. Background Discovery generation keeps
its 120-second deadline; background dispatch has 10 seconds.
Upstream deadline failures return HTTP 504. AI calls are not automatically retried,
avoiding duplicate paid attempts.

Concurrent requests share one token refresh. Browsers supporting Web Locks also
serialize refreshes across tabs. Remembered-token updates are synchronized, and
signing out hides the collection and closes record dialogs in other tabs. Pending
edits remain in local recovery; sign in again to resolve them.

Notes/comment save confirmations disappear after four seconds or when leaving
the record dialog. Play confirmations offer Undo for eight seconds and disappear
after that or when leaving the record. Errors and other notifications offering
Undo remain until dismissed.

## Hosted build and offline backups

Netlify runs `npm run build` and publishes `dist/index.html` and the static
`dist/assets/` directory, including the header logo. The build
empties the embedded collection CSV, snapshot metadata, fetched metadata,
covers and artist photos, retaining the placeholders needed by HTML export.
Fixed reference content (such as jazz definitions and curated artist/album
background notes) remains part of the application.
The build also minifies the application script's whitespace with esbuild;
the separate data blocks remain intact so exported HTML backups work offline.
The source `index.html` is not overwritten or published directly.

The hosted shell loads the current collection and images from Supabase. It does
not use an embedded collection or old browser imports as a fallback. If Supabase
is unavailable, it shows an explicit error and disables editing and HTML backup
export until loading succeeds. Use **Retry** on the sign-in screen to retry.
An unpublished database starts empty; the signed-in owner can import an existing
HTML backup or CSV to populate it.

Records, filters and counts become available as soon as the collection metadata
loads. Covers are fetched near the viewport; artist photos wait until their
view is opened. Artwork requests are deduplicated and limited to two concurrent
batches of up to five images to keep individual downloads smaller on mobile
connections. New covers are downscaled to a maximum 400-pixel dimension and
artist photos to 320 pixels. An artwork status line reports loading or failures;
**Retry artwork** retries failed images without reloading the collection.

The unfiltered Records view includes a listening home with a recently added
record, a favourite and a least-played record when available. Open **What should
I play?** above the collection to see it; it starts collapsed. Suggestions are
distinct and exclude CD-only entries; rediscovery uses saved play counts, not
listening dates. **Play next** adds a suggestion to the existing device-local
queue without logging a play. The home is hidden while browsing other views or
using collection filters.

**Collection tools → Fetch covers** normally fills only missing covers. Select
**Replace existing covers too** to refresh all Discogs-linked releases from
their primary Discogs image. This can overwrite uploaded or manually selected
covers; releases without a Discogs ID are skipped. Failed lookups keep their
existing covers. During a refresh, a database timeout is reported as a delay
and retried before completion. Keep the page open until the final cloud save is
confirmed; an unresolved failure is reported when the refresh finishes.

Immutable image content is cached in IndexedDB by its Supabase hash. Subsequent
visits still fetch the latest collection metadata, but unchanged artwork is
reused locally; a changed hash downloads a new image. Cache failures are reported
and do not prevent browsing or downloading images.

Disposable artwork now uses its own object store, capped at 150 images and 24 MiB
of estimated string storage, evicting least-recently-used images. The in-memory
cache is also capped at 150 images; complete HTML exports retain their own
resolved image set. The browser database upgrade removes only the old
`cloud-asset:` cache keys, not uploaded covers, HTML backups or pending recovery.
If a recovery write runs out of quota, disposable artwork is cleared and that
write is retried once. No server artwork is deleted.

**Save HTML to...** still creates a standalone backup containing the currently
loaded records, notes, scores, covers, artist photos and fetched metadata.
Exports from the hosted site also embed the header logo. Opening
that exported file locally works offline without Supabase. Keep an export before
switching an existing deployment to the hosted shell.
Export waits for any remaining artwork, including photos not yet viewed. Missing
images fail the export explicitly instead of creating an incomplete backup.
Ordinary cloud saves and recovered pending edits preserve unresolved image
references, so editing before artwork finishes cannot drop covers or photos.

Deploy using Netlify's Git build, not a drag-and-drop upload of the source HTML.
The publish directory must be `dist`; functions remain in `netlify/functions`.
For local checks, run `npm run build`, `node --test tests/build.test.js`, and
`npm run test:e2e`. The browser tests build and exercise the hosted shell as well
as the original offline-capable source.

## Setup

1. Run [setup.sql](./setup.sql) in the Supabase SQL Editor.
2. Create the owner account in Authentication > Users. The account UID must
   match the UID in the SQL policies/function and the app's cloud configuration.
3. Keep the Project URL and **publishable** key in the app configuration. Never
   put a service-role key, secret key, or password in the HTML or repository.
4. Deploy the project to Netlify over HTTPS.
5. On the private collection screen, choose **Owner sign in** and enter the owner credentials.
6. Check the initial collection, then choose **Publish collection**. This
   saves records, notes, scores, images, and fetched metadata privately.
   Save an HTML backup before publishing.
7. Open the hosted URL in another browser to confirm it requires owner sign-in.

Email/password sign-in is used; there is no email redirect flow requiring the
Netlify URL during initial setup. Configure Supabase's Site URL when the hosted
URL is known, particularly before using password-reset email flows. Public
sign-ups can be disabled; creating another account does not grant owner access.

## Private purchase prices

Purchase prices are stored separately from the collection snapshot in
`collection_prices`. Only the configured owner can read them or save them via
`save_collection_prices`; the save checks a version to detect changes from
another device. Prices are euros, with up to two decimal places. Zero means
zero, while an empty field means unknown. Enter a price when adding a release
or edit it under **Release details** in the record. If the private price save
fails while adding, the release remains in the collection and the form offers
a retry. Prices are associated with a Discogs release ID or, for manually added CDs, a generated
manual ID. Multiple copies of the same Discogs release cannot have separate prices.
Deleting a record does not delete its price.

Manual CD prices require the updated `save_collection_prices` function in
[setup.sql](./setup.sql). Run it in the Supabase SQL Editor before deploying
this version, and reload open app tabs. Older app versions cannot read manual
price IDs; keep an HTML backup and update all devices before adding them.

For an existing deployment:

1. Keep a backup and run the updated [setup.sql](./setup.sql) in the Supabase
   SQL Editor, then deploy the updated app. Until deployment, old app versions
   cannot save collection snapshots containing the purchase-price column.
   Reload all open tabs after deployment.
2. Sign in as owner. If **Move old public prices** appears in Collection tools,
   first choose **Download old public CSV** and keep that file private. Then
   choose **Move old public prices**. This saves valid prices privately and
   removes the price column from the current public snapshot. Editing is blocked
   until the move succeeds. The preview identifies ambiguous, unmatched and
   invalid values. If you choose to proceed despite them, those values are
   removed from the public snapshot without being saved privately; correct and
   import them from your old CSV afterward.
3. If there are no existing public prices, open **Export CSV → Private prices →
   Import purchase prices** and select a Discogs collection CSV. The importer
   previews matches by release ID, skips duplicate IDs, invalid amounts and
   missing releases, and asks before replacing any existing prices. It never
   imports other record fields.
   The app does not synchronize prices with Discogs.

The public snapshot may have exposed old prices before the move; removing them
cannot revoke old downloads, deployments, Git history or other copies. The SQL
update alone does not remove existing values from the public snapshot.

Owner CSV and HTML backups contain private prices and should not be shared.
Backups created while signed out do not include private prices.
Hosted HTML restoration replaces prices from an included Collection Buy Value
column together with the collection, wishlist, favourites and journal in one
transaction. A present but empty price column clears prices; an older backup
without that column leaves them unchanged. The confirmation explains replacement.

Hosted CSV collection imports remain merged imports. Valid nonblank prices are
merged in the same transaction as the records; blank and unrelated prices are
preserved. The importer asks before replacing existing prices. Invalid amounts,
invalid price IDs or conflicting prices for duplicate IDs reject the import,
not just the price portion. A private-price version conflict rolls back the
collection too. Lost responses verify both the collection and included prices,
and pending imports preserve their original data for retry.

**Export CSV → Private prices → Import purchase prices** remains available for
price-only imports without changing records; its preview still identifies skipped
or unmatched rows.
Offline HTML backups contain their prices locally and must also be kept
private. If private storage is unavailable, owner backup export is blocked
rather than silently omitting prices.

## Private wishlist

Run the updated [setup.sql](./setup.sql) and deploy the app. Sign in as owner
to view and edit the wishlist on the hosted site. It is stored separately in
`collection_wishlist`, with owner-only access and version-checked saves; it is
never part of the collection snapshot. Reload another device to see
changes. If a save conflicts, reload before trying again.

On the first owner sign-in on each browser, its existing local wishlist is
merged into the cloud wishlist by artist and album. The old browser data is
removed only after the merge succeeds. If migration fails, it remains in that
browser; reload after resolving the error. A browser not yet migrated may
reintroduce an older item that was deleted elsewhere, so migrate each device
before cleaning up the combined list.

Owner HTML backups include the wishlist and must be kept private. Restoring one
replaces the private wishlist together with the collection in one transaction.
If any replacement fails, none of the transaction is applied;
retry with the same backup. Older HTML backups without a wishlist leave it
unchanged. CSV exports do not include the wishlist. Signed-out HTML exports
contain no private wishlist. Standalone HTML backups store wishlist edits in
the browser, so save a new HTML backup to transfer later edits.

## Daily music fact and private favourites

Select **The Crate** title to show or hide a curated music-history fact with a
source link and a listening-session shortcut. The fact is hidden on page load,
changes at local midnight and cycles through 18 facts. Facts are
included in the app, so showing them works offline without an AI or API call.

Before deploying this version, run the updated [setup.sql](./setup.sql) in
Supabase. Records and CDs can be marked as favourites in their detail view. Favourites are
stored separately in `collection_favourites`, readable and writable only by the
owner; the public collection and visitor views do not contain them. The
Favourites shows records or CDs according to the current view, independently of
scores and filters. Select Favourites again to return to that view. A release
containing both vinyl and a CD appears in both lists when favourited.
Saves use a version check; if another device saved first, reload before trying
again. Favourites are keyed by release ID where available, or by the app's
artist/title key for releases without an ID. A removed release's favourite
remains stored and can reappear if the same release is added again.

Owner HTML backups include favourites and must be kept private. Restoring a
backup containing favourites replaces them atomically with the collection after
confirmation; older backups
without them leave them unchanged. CSV exports and signed-out HTML backups do
not include favourites. Offline HTML backups keep favourites in browser
storage; save a new HTML backup to transfer later changes. If private storage is
unavailable, owner HTML backup export is blocked rather than silently omitting
favourites.

## Private listening journal

Run the updated [setup.sql](./setup.sql) before deploying this version. The
owner-only journal is stored separately from the collection snapshot and is
loaded only when logging a play, opening the journal or collection insights,
or exporting/restoring an owner HTML backup. If journal storage is unavailable or the SQL has not
been applied, logging a new play is blocked with an error; existing counts are
not changed. Visitors cannot read the journal.

Logging a record play records its date and time; existing counts cannot be
backdated, and CDs remain catalogue-only. Select the record-shelf artwork at
the top of the page to open the journal; on desktop, it is also available under
**Collection tools → Listening journal**. Compact rows show the listening date,
time, artist and album, with the latest plays first. Search by artist or album;
search ignores accents and case. Previous/Next browse 20 matching entries per
page, without discarding older history. The list scrolls within the dialog;
long names stay compact and their full text is available on hover. A trash
button removes a date after confirmation.
**Clear journal** removes all dated plays, including those on other pages or
hidden by search, after confirmation. It leaves record play counts unchanged.
Cloud clearing is atomic and refuses to overwrite a newer journal from another
device; reload and confirm again if a conflict occurs. For a published
collection, the previous state is included in the automatic snapshot before
the clear.

The journal shows dated plays and the current month's total. Undo removes the
date created by that play and restores its count and queue position. The
minus button only corrects the count; it does not delete a dated entry.
Individual journal dates can be removed without changing play counts.
**Collection insights** shows this month's dated plays in the device's local
time and the three most recent dated plays across all time. Older play counts
may lack dates, and removed journal entries are excluded. Hosted insights
fetch a three-entry journal page and its month total, not the full history.

The updated SQL migrates existing dates, preserving their IDs, into
`collection_journal_entries`; `collection_journal` keeps only the version.
Hosted search, totals and 20-entry pages are fetched from the database rather
than downloading the full history. Individual changes send only affected IDs
and entries. Full history is fetched only for complete backup exports/restores.
Reload every device after deploying: old bulk-save clients are rejected so
they cannot overwrite migrated dates with an incomplete history.

Logging a play saves its collection count and dated entry in one transaction.
Undo likewise changes both together. A failure rolls back both cloud changes.
The tentative count and operation remain in local recovery for an explicit
retry; do not log again. Lost responses are checked against both the collection
and affected entries. HTML exports include any pending play operation with its
tentative count. Editing is blocked until a pending play or restore is resolved;
after a version conflict, export a backup and load the latest collection instead
of retrying the stale save. Count-only corrections and deleting dates without changing
counts remain supported. Offline HTML backups continue using browser storage.

Owner HTML backups include the journal and must remain private. Restoring a
backup containing it replaces the private journal atomically with the
collection; older backups without it leave the journal unchanged. A failure to
load the journal blocks an owner backup rather than omitting it. CSV exports
and signed-out HTML backups do not include journal entries. Standalone HTML
backups keep later journal edits in that browser until a new HTML backup is
saved; they do not sync automatically.

## Saving and recovery

### Artist grouping

Releases without scanned artist credits share an artist page with a uniquely
matched Discogs identity already present in the collection. This avoids duplicate
cards when only some releases have been scanned. Release-specific identities
take precedence; conflicting IDs or ambiguous name variations stay separate.
Grouping does not rewrite the original artist credits or move collection data.

### Automatic versioned backups

After initial publication, each successful cloud mutation first captures a
complete snapshot of the collection, prices, wishlist, favourites and journal.
Multiple writes in one transaction produce one snapshot, not partial ones.
Failed transactions retain neither their writes nor a backup. The newest 30
snapshots are retained; these are change-based snapshots, not daily scheduled
exports. Snapshots reference immutable server artwork, which is preserved.

Open **Collection tools → Automatic backups** to restore a snapshot. Restoration
is atomic across all categories and first backs up the current cloud state.
Resolve pending local changes before restoring. Version conflicts apply nothing;
if a response is lost, all categories are checked before reporting success.
Snapshots are owner-only and remain in the same Supabase project, so continue
keeping periodic standalone HTML backups for protection against project loss.

Run the complete updated [setup.sql](./setup.sql) before deploying, then reload
all devices. The Phono stage disclosure has been removed from Records details.

- Owner changes save automatically after a short delay. Wait for **Saved to
  cloud** before closing the page. Display preferences and the listening queue
  remain local.
- Ordinary saves send only changed entries from the large metadata sections.
  The database still stores and updates the complete snapshot atomically.
  Initial publication and snapshots with unsupported metadata use a full save.
  For an existing deployment, run the updated [setup.sql](./setup.sql) before
  deploying the app; otherwise delta saves will fail until the SQL is applied.
  Older open tabs can still save full snapshots, but should be reloaded.
- A database statement timeout is retried up to twice, with short delays, while
  the page stays open. If it still fails, the status identifies whether artwork
  upload or the collection save failed. Check Supabase database logs and query
  performance if timeouts persist; retrying does not fix an overloaded database.
  A statement timeout cancels that save transaction; it is not a successful save
  with a harmless warning. A later successful save includes the pending edits,
  which can explain why they eventually appear on other devices. Keep the page
  open until **Saved to cloud** appears. For recurring failures, use Supabase
  **Logs → Postgres** to find the `57014` entry at the time of the failure and
  check the failing statement, lock waits and database resource usage before
  changing timeouts. Do not share access tokens or private collection contents
  when reporting diagnostics.
- **Save / retry cloud changes** retries failed saves. Pending snapshots are
  stored in this browser's IndexedDB and recovered after reload for the signed-in
  owner. Recovered changes retry automatically when their cloud version still
  matches; unpublished collections still require explicit publication.
  When connectivity returns, the page retries pending cloud changes; keep the
  page open until it confirms **Saved to cloud**. Browser storage can still be
  cleared or unavailable; keep HTML/CSV backups.
- Successfully generated album summaries are saved with the shared collection
  and reused on later visits. Choosing **Refresh album summary** intentionally
  requests a new AI summary. New summaries use two paragraphs: recording and
  personnel context, followed by tracks and listening details. Available
  collection credits and track titles and Discogs metadata inform the request,
  but AI output may still contain mistakes. Existing summaries are not
  automatically regenerated.
- **Collection enrichment** links to the existing Discogs release-information
  workflow and previews an optional batch of up to ten AI summaries. It skips
  albums with existing summaries or background notes, runs one request at a
  time, and stops on the first failure or after the current request when
  stopped. Keep the page open and check cloud status; generated summaries save
  through the normal collection workflow. Album details and credits are sent to
  Gemini, whose usage may be billed separately from Netlify. Saved summaries
  are part of the public collection.
- **Collection insights** summarizes artists, labels, release decades, scores,
  and play counts. Wishlist cards link to exact artist or clue matches in the
  collection; the wishlist remains private.
- **Collection health** calculates missing covers, tracklists, credits and
  recording years from saved data when opened. Expand a category to see its
  releases; it does not fetch external information.
- **Musician connections** in a release's details finds other records and CDs
  sharing saved composer or personnel credits. Name matches are not proof of
  identity, and incomplete credits can hide connections.
- **Check Discogs** on a Discovery or wishlist card searches for an exact
  artist/title match when requested. A unique match links to the Discogs master;
  confirm the album yourself. AI explanations are not verified by this check.
  The search requires the configured Discogs token and uses its API quota.
- If another browser saved first, the server rejects the stale write. Export
  your pending edits, then use **Load latest cloud collection**. It explicitly
  asks before discarding pending changes. There is no automatic conflict merge.
- Other open tabs do not receive live updates. Open/reload the site or choose
  **Load latest cloud collection** to fetch the latest version.
- HTML import while signed in replaces the shared collection after an additional
  confirmation. CSV import merges records and saves the result to the cloud.
- If cloud loading fails on the hosted shell, the app shows an error without
  displaying stale collection data and disables edits. Older self-contained HTML
  deployments can still show their clearly labeled local fallback.
- Sign-in lasts for the current browser tab session by default. Select **Remember
  me on this device** when signing in to keep the session across closing and
  reopening the site, including an iPhone home-screen shortcut. Use this only on
  trusted devices: session tokens are saved in local storage, not the password.
  Tokens refresh when needed; Supabase session expiry/revocation or clearing
  browser storage can still require signing in again. Sign out removes the saved
  session from this browser. Safari and home-screen shortcuts may use separate
  storage, so sign in in the one you use. Passwords and the remember-me selection
  are never included in HTML exports.

## Storage and access

`collection_state` stores a versioned collection snapshot. `save_collection`
checks the owner UID and atomically compares the version before saving.
Anonymous users have SELECT permission only.

`collection_assets` stores immutable, content-addressed image data. Unchanged
images are reused instead of uploaded with each note edit. Old, unreferenced
assets are retained, so monitor storage usage as the collection grows.

The free Supabase tier can pause inactive projects. Resume the project in
Supabase if it becomes unavailable. Netlify deployment does not back up database
contents; keep independent exports.

## Background Discovery on Netlify

Discovery keeps the configured `GEMINI_DISCOVERY_MODEL` (default
`gemini-3.8-flash`). The `discovery` function queues work and returns a job ID
immediately. `discovery-background` generates the 12 candidates; the page polls
for results and still filters owned albums locally to show three suggestions.
Album summaries remain synchronous and use their separate model setting.

- Deploy the whole repository through Netlify's Git build, including
  `package.json` and `package-lock.json`; uploading only the HTML is not enough.
  The build uses Node.js 22 and installs `@netlify/blobs`.
- Keep the Discovery storage helper as an ES module with a static import of
  `@netlify/blobs`, so Netlify's dependency tracer includes the SDK in each
  deployment archive.
- The Netlify plan must support Background Functions and Netlify Blobs.
  Modern function entry points are used for automatic Blobs credentials.
  No new secret key or Supabase table is needed.
- Keep `GEMINI_API_KEY` and any `GEMINI_DISCOVERY_MODEL` override available in
  the **Functions** environment scope, including the background worker.
- Background dispatch uses Netlify's read-only runtime `URL` variable. Do not
  substitute `DEPLOY_URL`, which is a build-time variable and is not guaranteed
  in Functions. Dispatch targets the site's main published URL.
- Generation has a two-minute deadline. The page polls every two seconds for
  up to three minutes; individual submit/status requests time out after 15 seconds.
  Keep the Discovery dialog open. Closing or reloading stops waiting and does
  not cancel an already accepted server job.
- Jobs use unguessable IDs, expire after ten minutes, and are deleted by the
  hourly `discovery-cleanup` scheduled function. Clues are removed from the stored
  job as soon as generation finishes. Cleanup runs automatically on the published
  production deploy, not Deploy Previews.
- Album-summary, Discovery-submission and background functions emit structured
  completion log entries; Discogs logs failures and slow requests to avoid
  flooding logs with routine lookups. Entries include function name, status where
  available and elapsed time, but omit album prompts, search terms and secrets.
- If submission fails, inspect the `discovery` function logs. For generation
  failures inspect `discovery-background`; job data is in the `discovery-jobs`
  Blobs store. Do not share API keys or the contents of private jobs.
