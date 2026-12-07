# Tabcove

A local visual manager for browser tabs, saved links and revisit topics. Built for
Microsoft Edge; also runs in Safari as a temporary extension.

A personal project, shared because it works for me. Not affiliated with or endorsed by
Microsoft or Apple. MIT licensed.

**Version 1.3.1:** a local, no-server Manifest V3 extension based on [PRD.md](PRD.md).
It covers all normal windows in the installed Edge profile, not other profiles
or InPrivate. The dashboard uses genuine screenshot previews, not remote images.

## Install in Microsoft Edge

1. Run `npm ci --ignore-scripts && npm run package` in this folder.
2. Open `edge://extensions` in the profile you want to manage.
3. Turn on **Developer mode**.
4. Choose **Load unpacked**, then select the generated `dist/Edge-Tab-Manager`
   folder (or this folder directly for development).
5. Open Edge's Extensions menu, pin **Tabcove** if desired, and click
   its toolbar icon. It opens the dashboard or focuses the existing dashboard.
6. Click **Enable screenshots** and approve Edge's optional site-access prompt.
   This permits local viewport capture on supported sites; without it, managing
   links/tabs still works.

## Safari (temporary)

In Safari, turn on the developer features, then use **Develop > Add Temporary Extension**
and select this folder. Safari removes temporary extensions when it quits or after 24 hours.

No running server is needed to use the extension (Node is only needed to package it).
Managed-device policy may disallow unpacked extensions or screenshots. Do not
enable InPrivate; this extension deliberately declares it unsupported.

## Use

**Open tabs:** search titles/URLs, filter by window, select cards or all results.
**Save** leaves tabs open. **Save & close** closes only successfully saved tabs.
**Close** does not save. Destructive actions require confirmation, with an
explicit checkbox to override pinned-tab protection.

**Categories:** the dropdown immediately left of Save applies to both Save and
Save & close. Start with Work or choose Personal, Uncategorised, or a custom
category. **Add category** asks for a unique name. Names ignore case and outer
whitespace; Work, Personal, Uncategorised, and Add category are reserved.
**Manage categories** edits or deletes custom categories in either view.
Deleting a category moves its saved links to Uncategorised, keeping names and
screenshots and leaving browser tabs alone. Built-in categories are permanent.
Saved Links separates cards into category sections, each with a heading and
matching-link count, in the same order as the category dropdown. Empty categories
are hidden. Search and category filters apply across sections; sorting applies
within each category. Select All covers every visible section, and Open links
follows the displayed category/card order. Re-saving a URL
updates its category instead of making a duplicate. Existing older links upgrade
to Uncategorised; categories and assignments persist after restart.

Screenshots are captured as you normally visit supported pages once access is
enabled. **Capture missing** covers the filtered results; **Refresh screenshots**
covers selected tabs. Both warn before temporarily activating tabs. Cancel is
available, and changing tabs/windows yourself stops the batch without stealing
focus back. Sleeping tabs may wake or reload.

**Saved links:** search/sort/select, then **Open links** to choose a specific
existing window or one new window for the whole selection. Opening keeps links
saved, even if the URL is already open. **Delete** affects only the saved library,
not browser tabs.

**Revisit Topics:** select open tabs and choose **Save topics** to keep only their
current page titles, leaving the tabs open. No URL, screenshot, or category is
attached, and this does not add entries to Saved Links. Use the third tab,
**Revisit Topics**, to search/sort the plain-text list, **Edit** topic names,
**Add topic** manually, or select and confirm **Delete topics**. Repeated names
are kept once, ignoring case and surrounding whitespace. Blank names are rejected;
an edit cannot overwrite another topic. Topics persist after reload/restart.
Page titles are used even when a link has a custom display name. Titled internal
pages and pinned tabs can supply topics; no screenshot access is needed.

**Rename:** each card in both views has a Rename button. Enter a custom name and
choose Save name (or press Enter). The name is shared across the exact URL in
both views, survives reload/restart, and is kept when saving that page again.
Renaming an unsaved open tab does not implicitly save it. This changes only
Tab Manager's display name, not the website/browser tab's actual title.
Saved custom names are included in backups. URL-level name preferences remain
when a saved entry is deleted; they are not additional saved links.

Select All affects only visible filtered results. Changing filters removes
hidden items from selection. Results and per-item failures appear above the grid.
Checkboxes support Space; dialogs support Escape and normal Tab navigation.

## Privacy, backup, and limits

- Links, screenshots and revisit topics stay in the profile's local IndexedDB. There is no
  telemetry, sign-in, cloud sync, or remote screenshot service.
- **Export backup** downloads a JSON file containing all saved URLs, titles,
  dates, categories, revisit topics, and available images. It is **not encrypted** and may contain sensitive
  content. Extension uninstall or profile deletion can erase the local library.
- **Import backup** validates and previews a merge before writing. Exact URLs
  are deduplicated, including query strings and fragments. Earlier first-saved
  dates and newer metadata/images win; existing metadata wins timestamp ties.
  Failed imports leave the previous library unchanged.
- Backup format version 3 includes revisit topics, custom categories (even empty ones) and link
  assignments. Imports preview category counts and merge matching names
  case-insensitively, remapping IDs. Newer link metadata decides the category,
  with existing assignments retained on timestamp ties. Version 1 backups still
  import; their links use Uncategorised. Version 1/2 imports leave topics untouched.
  Topics merge by normalized case-insensitive name, preserving the earliest
  creation date and newer metadata, with existing metadata winning ties. Renamed
  topics with different names remain separate on merge. Older releases cannot
  import version 3. Backup buttons in Saved Links and Revisit Topics always cover
  the entire library, not just the current view.
- Up to 100 custom categories with names of at most 80 characters. Category
  deletion/reassignment and imports are atomic; storage failures leave existing
  categories, names, links and images unchanged.
- Revisit Topics limits: 10,000 topics, 4,096 characters per topic name and 5 MiB
  total. Topic records contain only ID, title and dates. Invalid edits/imports or
  quota failures leave existing data unchanged; topic deletion never deletes
  corresponding saved links or browser tabs.
- Supported opening/saving schemes: HTTP/HTTPS. Valid non-web URLs in imported
  backups are labeled unsupported and cannot be opened. Unsafe schemes,
  malformed records, and invalid images are rejected.
- Library limits: 10,000 links, URL length 8,192, title length 4,096, image size
  512,000 bytes, 25 MiB total saved images, 48 MiB backup file, image dimensions
  at most 4,096 pixels per side.
- Captures are compressed JPEG previews, bounded to 720 × 450 pixels, and show
  only the visible viewport. Saved images are historical, not offline web pages.
- Live previews are stored separately in local IndexedDB with a 100 MiB budget.
  Dashboard reloads, failed/cancelled refreshes, and browser restarts do not erase
  the last successful image. On restart/new tab IDs, a matching exact-URL image
  may be reused as a historical preview. Duplicate live tabs retain their own
  captures while available. Live images are loaded lazily from local storage,
  rather than sending the whole cache through extension messages.
- Capturing reclaims snapshots for URLs no longer open and redundant history;
  it does not silently evict snapshots of open URLs. If storage is full, capture
  reports an error and existing previews remain intact. Saved images stay in the
  separate library and are unaffected. Live preview caches are not in backups.
- Custom names are limited to 4,096 characters, 10,000 URLs, and 5 MiB total.
- Updating from version 1.0 migrates still-available session previews and preserves
  the saved library. Images already lost from the old cache need recapturing once.
- Long manual captures stop after approximately four minutes to avoid the MV3
  five-minute request limit. Use Capture Missing to continue remaining tabs.
  Interrupted operations are reported and never automatically replayed.
- Internal Edge pages, file URLs, and policy-blocked captures show placeholders.
  Closing pages may lose unsaved work; confirmations do not restore form data.

## Development and validation

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run test:edge
npm run package
```

Runtime is bundled vanilla HTML/CSS/JavaScript; npm is only for development and
tests. `check` validates JavaScript syntax, DOM controls, manifest permissions,
and local-only assets. `test` exercises library validation/merging, selection,
safe close ordering, pinned protection, and browser races.

`test:edge` requires installed Microsoft Edge. It launches temporary isolated
profiles and a local fixture server, and never attaches to the user's browser.
The capture test uses a **test-only copy** with host access pregranted; a second
profile tests the shipped optional-permission manifest without that access.
The interactive native permission-approval prompt is not automated.

Verified in Microsoft Edge **155.0.4283.45** on Windows: three-window inventory,
genuine capture/focus restoration, durable images and deduplication, pinned
protection, Save & Close, existing/new-window opening, backup round trips,
actual IndexedDB rollback, invalid/corrupt-image imports and decoded-dimension
checks, 500-card filtering/selection, keyboard dialogs, a compact 720px layout,
library persistence after browser restart, and permission denial with saving
still usable. Version 1.1 also verifies failed-refresh retention, rename in both
views, custom-name backup round trips, live previews after restart/new tab IDs,
and migration of the version-one library. See the generated report for the
current acceptance checks; unit/static checks cover retention under cache
pressure, rename validation/rollback, and atomic name/library snapshots.
Version 1.1 verification passed 42 unit tests and 22 actual Edge checks.
Version 1.2 adds focused category tests and isolated Edge checks for the dropdown,
unique names, category editing/deletion, filtering, persistence, backup merging,
legacy migration, and real IndexedDB rollback. See the current generated report.
Version 1.2 verification: **51 unit tests and 25 actual Edge checks passed**,
along with the static/syntax checks, in Edge **155.0.4283.45**.
Version 1.3 adds focused unit and isolated Edge checks for text-only topic saving,
editing/deletion, filtered selection, backup/legacy compatibility, rollback and
restart persistence. Current results are in the generated Edge report.
Version 1.3 verification: **60 unit tests and 31 actual Edge checks passed**,
along with static/syntax checks, in Edge **155.0.4283.45**. The previous version
1.2 database upgrades with existing links, names, categories and screenshots intact.
Final version 1.3.1 verification: **62 unit tests and 33 actual Edge checks passed**,
along with static/syntax checks, in Edge **155.0.4283.45**. Saved-category sections,
filtered counts, cross-group selection, visual-order opening and targeted deletion
are covered, including a 500-card fixture spread across four categories.

Results: `test-results\edge-report.json`, `test-results\open-tabs.png`, and
`test-results\saved-links.png`. Test profiles are removed after the run.
The topic-list screenshot is `test-results\revisit-topics.png`.
The grouped-library screenshot is `test-results\saved-category-groups.png`.
Managed-policy behavior and browser unsaved-form prompts require environment-
specific manual checks; do not infer their support from the fixture tests.

`npm run package` copies runtime files into `dist\Edge-Tab-Manager`. After
changing source, repackage and click **Reload** on the extension at
`edge://extensions`. Keep using the same installed folder to preserve its ID
and profile-local data; export a backup before moving or reinstalling.

For the version 1.3.1 update, click **Reload** on the existing extension, then
refresh its dashboard. Do not remove and reinstall the extension.

