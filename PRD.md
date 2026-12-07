# Edge Tab Manager - Product Requirements Document

Date: 2026-10-12
Status: Implementation authorized and delivered; user-confirmed scope.

## 1. Goal and current deliverable

Provide a minimal visual dashboard to review Microsoft Edge tabs, close or save
selected tabs in bulk, and open or delete saved links with screenshot previews.
Version 1.3 also provides a separate, editable Revisit Topics list containing
page titles only, without associated URLs or screenshots.

The user accepted all eight recommendations on 2026-10-12. This document
replaces the deleted provisional PRD; it is based on those answers, not assumed
approval. The user subsequently authorized implementation with "Build this"
on 2026-10-12. The extension and test tooling now implement this scope; see
README.md for installation, verified behavior, and environment-specific limits.

## 2. Confirmed decisions

| # | Topic | User-confirmed scope |
| --- | --- | --- |
| 1 | Browser coverage | All normal windows in one Edge profile; exclude InPrivate. |
| 2 | App format | Full-page Edge extension dashboard. |
| 3 | Screenshot capture | Capture on normal visits, plus Capture Missing and Refresh Selected buttons. Manual capture may temporarily activate tabs after warning. |
| 4 | Saving | Separate Save and Save & Close actions; deduplicate exact URLs. Re-saving updates the existing entry. Persist before closing. |
| 5 | Library | Local-only persistent links and screenshots, search, sorting, and export/import backup. Opening retains saved links. |
| 6 | Safeguards | Confirm Close, Save & Close, and Delete. Protect pinned tabs unless explicitly overridden. Select All affects only filtered results. Always choose an existing window or one new window when opening. |
| 7 | Design | Light theme, off-white/charcoal/muted gold, generous whitespace, restrained serif headings, keyboard accessibility. Defer dark mode. |
| 8 | Delivery | Write the PRD and update the global skill, then stop for review before building. |

**Coverage contract:** "all Edge instances" is now explicitly scoped to all
normal windows visible to the installed extension in one profile. Other
profiles, OS users, and InPrivate windows are not covered. The UI must state
this limitation rather than imply system-wide access.

## 3. Core user flows

### Open Tabs

1. Open the extension dashboard and see a screenshot-card grid for eligible tabs
   across all normal windows in the current profile.
2. Search by title/URL, filter by window, and sort by window/tab order or title.
3. Select one or multiple cards, or all filtered cards.
4. Use Save to keep tabs open and add/update library entries.
5. Use Save & Close to save and then close successfully persisted tabs.
6. Use Close to close selected tabs without saving.
7. Capture Missing previews or refresh selected previews when desired.
8. Alternatively choose Save topics to keep just page titles in Revisit Topics,
   without saving links or screenshots and without closing tabs.

### Saved Links

1. Switch to Saved Links and see persisted screenshot cards segregated into
   category sections, each with a heading and visible-result count.
2. Search title/URL and sort by newest saved, oldest saved, or title.
3. Select one or multiple entries and choose Open.
4. A destination dialog always lists current eligible windows and New Window.
5. Append links to the chosen existing window, or create exactly one new window
   for the entire selection. Keep links saved afterward.
6. Delete selected saved entries in one confirmed action, without closing tabs.

### Revisit Topics (requested 2026-10-12; version 1.3)

1. Switch to the third primary tab, Revisit Topics.
2. Review a text-only list of titles previously saved with Save topics.
3. Search/sort the list, edit any topic name, or add a topic manually.
4. Select topics and confirm Delete topics without affecting links or live tabs.
5. Keep topics locally across reload/restart and include them in library backups.

### Backup and restore

1. Export saved links, screenshots, categories and revisit topics to a local backup.
2. Import a backup through an explicit file picker.
3. Validate the backup, preview the import counts, and confirm a merge.
4. Merge by exact URL without clearing unrelated existing entries.

## 4. Functional requirements

### Inventory and selection

- Enumerate every eligible normal tab/window in the extension's profile.
  Exclude the manager dashboard itself and InPrivate windows.
- Show window labels with session-local numbering and active-tab titles so
  destinations are recognizable. Do not expose only opaque window IDs.
- Update inventory on tab/window creation, closure, movement, and navigation.
- Maintain separate selections for Open Tabs, Saved Links and Revisit Topics.
- Select All selects only currently filtered results. Filter changes remove
  newly hidden items from selection and update the announced selected count.
- Removed items leave selection immediately; bulk actions revalidate targets.

### Screenshots

- Use genuine visible-viewport captures, not generated previews, remote
  screenshot services, or full-page scrolling captures.
- Capture normally visited tabs when permissions and browser conditions allow,
  without forcing focus changes. Refresh on subsequent visits with throttling.
- Show placeholders for Missing, Unsupported, Permission Denied, Capture Failed,
  and capture-in-progress states. Never present a placeholder as a real capture.
- Display capture timestamps. Saved screenshots are historical, not a promise
  that the current page still looks the same.
- On navigation, invalidate the live tab's previous-URL preview.
- Version 1.1 retention fix: persist last successful captures in IndexedDB;
  a failed/cancelled refresh must not replace an image with an empty result.
  Match exact URLs when reusing history after restart or new tab IDs, show capture
  timestamps, and never display another URL's image. Preserve open-URL snapshots
  under cache pressure; report capacity failures rather than silently evicting.
- Manual Capture Missing covers missing eligible previews in the filtered view;
  Refresh Selected covers selected open tabs.
- Before a manual batch, explain temporary activation and possible waking or
  reloading of sleeping tabs. Show progress and Cancel.
- Serialize capture within each window and respect browser capture limits.
  Verify the intended tab and URL immediately before attaching a capture.
- Restore prior active tabs and window focus after completion, failure, or
  cancellation when still valid. Pause/cancel on intervening user activity rather
  than stealing focus back or capturing an unintended page.
- A missing image does not block saving a valid URL. Saving must not implicitly
  traverse tabs or require a successful screenshot.

### Save and Save & Close

- Store exact URL, title, saved timestamps, and the latest available matching
  screenshot. Exact URL includes query and fragment; do not strip parameters.
- Use a stable saved-record ID, not a browser tab ID.
- Re-saving updates title and last-saved timestamp, preserves first-saved time,
  and replaces the image only when a valid newer matching capture exists.
- Save is nondestructive and requires no closing confirmation.
- Save & Close requires confirmation and closes a tab only after its URL record
  has been durably persisted. Storage failure leaves that tab open.
- Recheck tab identity/URL before closing; if it navigated since saving, skip
  closure and explain why rather than closing a newly unsaved page.
- Allow a batch to report partial success with per-item reasons.

### Saved-link categories (requested 2026-10-12; version 1.2)

- Place a labeled category dropdown immediately left of Save in the Open Tabs
  selection toolbar. Offer Work (initial selection), Personal, Uncategorised,
  custom categories, and Add category. The chosen category applies to both
  Save and Save & Close and is remembered on this device.
- Add category opens a keyboard-accessible name dialog. Trim and Unicode-normalize
  names; require a unique, nonempty name without control characters. Compare names
  case-insensitively. Reserve Work, Personal, Uncategorised, and Add category.
  Limit custom names to 80 characters and custom categories to 100.
- Expose Manage categories in both views. Allow custom-category name edits and
  confirmed deletion; built-in categories cannot be renamed or deleted.
- Each saved exact URL has one category. Re-saving updates its category without
  duplicating it or losing its stable ID, first-saved date, custom name or preview.
- Category names/assignments survive dashboard reload and browser restart.
  Rename retains category IDs and existing assignments.
- Deleting a category atomically moves all its saved links to Uncategorised and
  removes the category. Preserve URLs, names, IDs, first-saved dates and images;
  update affected last-saved timestamps for deterministic backup merging.
  Storage failures leave both the category and links unchanged.
- Version 1.3.1: segregate Saved Links into separate category sections, each with
  its own labeled heading, visible-result count and screenshot grid. Use the
  same category order as the dropdown; omit categories without matching links.
  Retain card labels and the All categories filter.
- Search/category filters operate across the sections; hide empty sections and
  prune hidden selections. Apply the selected sort within each category.
  Select All covers all visible groups, and opening follows the visual order
  of categories and cards rather than the previous mixed-category sort order.
  Category rename/deletion/re-save updates headings and membership immediately.
  No data migration or changes to saved records, previews or topic lists are needed.
- Upgrade prior libraries without losing data; pre-category links appear under
  Uncategorised. A stale/deleted save destination fails explicitly and never
  closes its affected tab through Save & Close.
- Export backup format version 2 includes record category IDs and all custom
  categories, including empty ones. Still accept version 1 as Uncategorised.
  Validate unique names/IDs, limits, and every record reference before mutation.
  Preview category counts, then merge category names case-insensitively and remap
  imported IDs safely. Later link metadata wins category assignments; existing
  assignments win timestamp ties. Import records, names, and categories atomically.
  Version 1.3 retains these fields and adds topics in backup format version 3.

### Revisit Topics

- Add a Save topics action to the Open Tabs selection toolbar, independent of
  Save and Save & Close. Save selected page titles only; never implicitly save
  URL records, read/save screenshots, activate tabs, or close tabs.
- Revalidate live tab identity and URL before reading its current page title.
  Use the actual page title (not URL fallback or a custom shared link name).
  Missing/blank/invalid titles and navigation/storage failures report per-item
  errors. Pinned tabs and titled internal pages can supply topics.
- Store topic ID, editable title, createdAt and updatedAt in a separate local
  IndexedDB store. Do not retain source URLs, browser tab IDs, screenshots,
  category assignments or associations to saved links in topic records.
- Render a simple text list, not screenshot cards or placeholder images.
  Offer Add topic and an Edit button per row with accessible dialogs supporting
  Enter confirmation/Escape cancellation. Use text rendering, never HTML.
- Trim and Unicode-normalize names, require nonempty text without control
  characters, and keep repeated names once (case-insensitive comparison).
  Editing to another existing topic name fails explicitly without changes.
  Preserve topic IDs/created dates on edit; editing never renames a saved link.
- Support title search, alphabetical/recently updated/oldest updated sorting,
  filtered Select All, independent selection and confirmed bulk deletion.
  Topics have no Open action or screenshot/category controls.
- Persist across reloads and browser restarts. Upgrade old libraries without
  changing saved links, names, categories or images; begin with an empty list.
  Bound the list to 10,000 topics, 4,096 characters per name and 5 MiB total.
  Quota/invalid-edit failures leave existing data unchanged.
- Backup version 3 includes topics alongside the full existing library.
  Validate names, IDs, dates, count/byte limits, and reject URL/image/unknown
  fields in topic records before mutation. Preview topic counts and merge names
  case-insensitively with safe ID remapping. Preserve earliest creation dates;
  newer metadata wins and current metadata wins ties. Topic edits with different
  names are distinct on backup merge; backups do not track rename history.
  Version 1/2 imports leave existing topics untouched.
  Import links, names, categories and topics in one atomic transaction.

### Custom display names (requested 2026-10-12)

- Add Rename on cards in Open Tabs and Saved Links.
- Persist a trimmed, nonempty custom name for an exact URL and apply it in both
  views and all occurrences of that URL. Do not change website/browser titles.
- Renaming an unsaved open tab must not implicitly save it.
- Preserve custom names on re-save, navigation back to the same URL, and restart.
- Saved custom names must round-trip in export/import.
- Rename a saved title and its shared preference atomically, preserving record
  IDs, first-saved dates, URLs, and screenshots. Invalid/storage-failing renames
  leave both the record and preference unchanged.
- Existing version-one libraries upgrade without losing data. Disable Rename
  while a batch runs, and allow keyboard Enter confirmation and Escape dismissal.

### Close and delete safety

- Confirm Close, Save & Close, and Delete with item count and clear action labels.
- Pinned tabs remain protected unless the confirmation explicitly overrides
  protection. Saving pinned tabs without closing is allowed.
- Warn when closing all remaining tabs would close a browser window.
- Do not bypass browser before-unload prompts or claim closure without checking
  actual outcomes.
- Delete removes only selected saved records and unreferenced associated images.
  It never closes corresponding open tabs.
- Prevent repeated submissions while a batch runs. Errors and skipped items
  must be visible, not disguised as full success.

### Opening saved links

- Show the destination chooser every time, including for one selected link.
- List only eligible existing normal windows in the current profile.
- Revalidate the chosen window at confirmation and execution time. If it
  disappears, show an error/reselection rather than silently rerouting.
- New Window creates one window for all selected entries, not one per link.
- Preserve the displayed selection order. Opening an already-open URL creates
  a new tab; do not silently substitute switching to an existing one.
- Retain all saved entries after opening. Report per-link creation failures.
- Support HTTP/HTTPS reopening in version one. Other schemes are visible as
  unsupported; do not execute arbitrary `javascript:` or imported unsafe URLs.

### Export/import backup

- Export includes all saved metadata and associated available images in a
  versioned, documented local format. Browser tab/window IDs are not exported.
- Warn that backups may contain private URLs and sensitive screenshots; no
  automatic upload, encryption claim, or scheduled backup is implied.
- Import validates schema/version, URLs, timestamps, image types, file size, and
  record limits before mutation. Reject invalid input with actionable errors.
- Preview new, overlapping, unsupported, and invalid entries. Unsupported URLs
  cannot be reopened; invalid backup structure is rejected without mutation.
- Merge valid entries by exact URL. Preserve the earliest first-saved timestamp;
  use metadata with the later last-saved timestamp, keeping existing metadata on
  ties. Retain the latest valid image, or the existing image when import lacks one.
- Prefer an atomic merge. If storage/quota validation or persistence fails, keep
  the existing library unchanged and report failure.
- Export from a coherent library snapshot. Import never opens or closes tabs.
- Verify round-trip restoration of URLs, titles, dates, and available screenshots
  into an empty test library.

## 5. UI and visual design

Reference:
https://dribbble.com/shots/24866934-Davis-Attorney-Finding-Website

Adapt the reference's off-white canvas, charcoal framing, restrained gold accents,
editorial serif headlines, thin dividers, and generous whitespace. Do not copy
its branding, photographs, or exact layout.

- Compact header and three primary tabs: Open Tabs, Saved Links and Revisit Topics,
  with counts.
- Search/filter/sort row above a responsive screenshot grid.
- Cards contain a checkbox, preview/status, title, hostname, and relevant
  window/capture/saved-time information.
- Selection toolbar appears when items are selected, with selected count,
  Clear Selection, and relevant actions.
- Backup controls belong in Saved Links and Revisit Topics; they explicitly
  export/import the full library.
- No oversized hero, marketing sections, or visually noisy permanent toolbars.
- Use bundled/system fonts; no external fonts or assets required at runtime.
- Provide labeled controls, visible keyboard focus, Space checkbox toggling,
  accessible dialogs with focus trapping/restoration, Escape dismissal, screen
  reader announcements, reduced motion support, and WCAG AA contrast.
- Destructive actions must be distinguishable by wording and treatment, not
  color alone. Light mode is the only version-one theme.

## 6. Technical direction and browser constraints

This is an implementation recommendation within the confirmed extension scope,
not a claim that runtime integration has already been verified.

- Manifest V3 extension with a full-page dashboard, bundled HTML/CSS/JavaScript,
  service worker, and local persistence. No backend or native companion.
- Separate browser operations and persistence from UI logic to support testing.
- IndexedDB for durable records and bounded image blobs; `storage.local` for
  small preferences. Do not place screenshot libraries in sync storage.
- Request `tabs` metadata access. Visible-tab capture needs a separate suitable
  permission strategy; explain optional broad host access before requesting it.
- Chromium `tabs.captureVisibleTab(windowId)` captures the active tab's viewport,
  not an arbitrary tab by ID. `activeTab` is temporary target-specific access and
  is insufficient for silently capturing all background tabs from a dashboard.
- Verify Edge's actual capture methods, permissions, restricted schemes,
  minimized/sleeping tab behavior, and enterprise policy on the target version.
  The Edge API namespace support list is not method-level proof.
- Inventory/save/open should remain usable if screenshot permission is denied.
  Managed-device restrictions must appear as actionable limitations.
- Do not rely on persistent service-worker globals. Reconcile interrupted
  operations against durable state and live browser state; avoid blindly
  repeating destructive commands.
- No remote-debugging setup, profile-database scraping, telemetry, remote
  screenshot services, accounts, or cloud sync.
- Treat titles/URLs/imported metadata as untrusted text; never render as HTML.
- Extension uninstall or browser-profile deletion may remove the local library;
  explain this and make manual export easy to find.

### Logical data model

| Entity | Key fields |
| --- | --- |
| LiveTab | Ephemeral tab/window IDs, URL/title, index, pinned/active/discarded flags. |
| SavedLink | Stable ID, exact URL, title, categoryId, firstSavedAt, lastSavedAt, optional screenshot ID. |
| Category | Stable ID and unique name; three permanent defaults plus editable custom categories. |
| RevisitTopic | Stable ID, title, createdAt, updatedAt only; no URL or image. |
| Screenshot | ID, image blob/type/dimensions, captured URL, capturedAt. |
| Preferences | View/sort settings and explicit safety/capture choices. |
| BatchOperation | Stable targets, progress, cancellation, per-item outcome/reason. |
| Backup | Format version, export timestamp, saved records/images, categories and revisit topics (version 3; accepts versions 1/2). |

Bound image dimensions/quality and total storage; document implementation limits
before release. Evicting live preview caches must not silently delete saved
screenshots or links. Clean orphaned images without deleting referenced images.

## 7. Quality and acceptance criteria

Use a dedicated Edge test profile with the actual unpacked extension. Do not
perform destructive tests against the user's existing windows or library.

| Scenario | Required result |
| --- | --- |
| Three normal windows in one profile | Every eligible tab appears once; correct window labels; dashboard excluded. |
| Other profile and InPrivate windows | Not enumerated or persisted; coverage limitation is clearly stated. |
| Genuine automatic/manual capture | Correct tab/URL preview; automatic capture does not steal focus; manual warning, cancellation, and safe focus restoration work. |
| Permission denial, restricted page, sleeping tab | Accurate placeholder/error; library actions still work without a screenshot. |
| Filtering and Select All | Only matching visible cards selected; hidden items never affected. |
| Save, repeat Save, Edge restart | Exact-URL deduplication, timestamps, and durable metadata/images verified. |
| Category create/edit/delete, repeat save, restart | Unique names; selected save category retained; rename keeps assignments; deletion moves links to Uncategorised without deleting previews or tabs. |
| Category filtering and failed category writes | Hidden selection pruned; category/link/name changes roll back together; deleted destinations cannot trigger closure. |
| Grouped Saved Links | Built-in/custom sections have correct cards/counts; empty sections hidden; search/filter/sort and cross-group bulk selection work; opening preserves visual order; rename/deletion refresh headings/membership. |
| Save topics, edit/add/delete, reload/restart | Only titles/dates/IDs stored; no implicit link/image writes or tab closure; text-only list remains editable and durable. |
| Topic filtering, invalid edits, storage failure | Hidden selection pruned; separate selections; errors explicit; existing topics/links unchanged. |
| Save & Close with injected storage failure or navigation | Unsaved/newly navigated page stays open; accurate partial results. |
| Pinned and last-tab close | Explicit override and window-close warning; browser prompts respected. |
| Opening selected entries | Chooser always appears; correct existing destination or exactly one new window; entries retained. |
| Destination disappears | Explicit failure/reselection; no silent rerouting. |
| Bulk deletion | Only selected library entries/unreferenced images removed; open tabs unchanged. |
| Export/import round trip | Restores metadata/images/categories/topics; deterministic name deduplication and ID remapping; legacy versions preserve topics; invalid/quota-failing topic imports leave the full library unchanged; no tab actions. |
| Invalid, oversized, unsafe, or quota-failing import | Explicit rejection/error; existing library unchanged. |
| Worker interruption and rapid repeated clicks | No false completion, unintended repeated closure, or silent data loss. |
| Keyboard-only and 500-tab fixture | Accessible selection/dialogs and responsive interaction without eager all-tab capture. |

Targeted unit tests should cover selection/filtering, exact-URL deduplication,
safe save-before-close ordering, race handling, import validation/merge, and
transaction failure. Integration checks must record Edge version and permission
setup. A web-page mockup or mocked APIs do not prove browser-extension behavior.
Runtime tests and verification details are recorded in README.md and the generated
`test-results\edge-report.json`; do not treat the acceptance matrix alone as proof.

## 8. Out of scope and delivery gate

Version one excludes multiple-profile aggregation, native Windows app, InPrivate,
folders/tags, cloud sync, accounts, dark mode, other browsers, mobile, full-page
scrolling screenshots, and restoration of unsaved forms/authentication state.
Saved links and screenshots are not offline copies of page content.
The separately requested single-category classification is included in version
1.2; nested folders and multi-tag classification remain excluded.

Delivery milestones:

1. Validate target-Edge inventory/capture/permission feasibility.
2. Build dashboard, durable library, bulk safeguards, and backup/restore.
3. Run focused tests and isolated Edge acceptance checks.
4. Document unpacked installation, permissions, limits, and data/backup behavior.

The initial review gate was satisfied by the user's subsequent build request.
The release is an unpacked extension; installation into the user's real profile
is manual and is not performed by the integration tests.
On 2026-10-12 the user authorized creating a GitHub repository and pushing the
project. Source, tests and documentation are version-controlled on `main`.
Dependencies, generated builds/test artifacts and local session handoffs remain
local; the unpacked package is reproduced with `npm run package`.

## 9. Official sources

- Architecture: https://learn.microsoft.com/microsoft-edge/extensions/getting-started/architecture
- API support: https://learn.microsoft.com/microsoft-edge/extensions/developer-guide/api-support
- Permissions: https://learn.microsoft.com/microsoft-edge/extensions/developer-guide/declare-permissions
- Chromium tabs/capture: https://developer.chrome.com/docs/extensions/reference/api/tabs
- Screenshot policy: https://learn.microsoft.com/deployedge/microsoft-edge-policies/disablescreenshots

Sources were researched during initial planning on 2026-10-12. Browser behavior
must still be verified during implementation.
