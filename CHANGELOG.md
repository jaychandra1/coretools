# Changelog

All notable changes to CoreTools are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

Releases: write notes under `## [Unreleased]` as you go. Then run
**Actions → Prepare release** and pick patch, minor or major (or type a
version); it works out the number, moves the notes under the version
heading, bumps every version string and opens a pull request.
Merging it lets CI tag the release, which builds, signs and publishes it.
Where `master` accepts direct pushes, `npm version X.Y.Z -m "release: v%s"`
followed by `git push origin HEAD --follow-tags` still works: `npm version`
moves the notes itself, into the same commit and tag, and refuses before
changing anything when `## [Unreleased]` is empty.

## [Unreleased]

## [1.6.3] — 2026-12-15

### Changed

- **Pay for Premium by scanning a UPI QR code.** Paytm, PhonePe, Google Pay,
  BHIM or any UPI app fills in the UPI ID, the exact amount and your payment
  reference from the code, so there's nothing to type. (1.6.2 downloaded
  before this was added doesn't have it; this version brings it to
  everyone through the in-app update.)

### Fixed

- Releases no longer fail when Microsoft Store submission isn't set up: the
  Store step is skipped with a warning and the package stays available for a
  manual upload.

## [1.6.2] — 2026-12-15

### Changed

- **Pay for Premium by scanning a UPI QR code.** The payment screen now
  shows a QR code that Paytm, PhonePe, Google Pay, BHIM and any UPI app can
  scan: it fills in the UPI ID, the exact amount and your payment reference,
  so there's nothing to type. The UPI ID and reference are shown below it
  with Copy buttons, and the screen has much less text.

### Fixed

- **Premium sign-in works in the desktop app.** 1.6.1 was built without the
  account server, so Authenticator, Credential-Manager and Codec said
  "Premium sign-in isn't available in this build". This build connects to
  the CoreTools account server, so you can sign in with your email and
  unlock Premium.
- The web app at `/app` can reach the account server (its
  Content-Security-Policy now allows it).

## [1.6.1] — 2026-12-11

### Added

- **Premium, with no license keys.** Authenticator, Credential-Manager and
  Codec are now Premium; every other tool stays free. Sign in with your
  email — CoreTools emails a one-time code, no password — and Premium
  unlocks wherever you sign in with that email, desktop or web. A locked
  tool shows what it does and the prices, and lets you pick a plan: you get
  a payment reference and the payment details, and once the payment is
  confirmed Premium turns on by itself. Premium keeps working offline for up
  to 30 days. If Premium ends, the Authenticator and Credential-Manager
  still let you unlock and export your data. The account server and its
  admin portal are new in `server/`.

### Changed

- **Cleaner, more consistent screens.** Every section's toolbar now has the
  same control height, so rows line up as you switch tools. Codec's
  categories use the same tab style as JSON-Studio. Grammar-Polisher's
  suggestions panel lines up with the editor and has a proper header. Every
  text field and dropdown shows the same focus ring. On phones and narrow
  windows the tools get a row of their own, and the open one stays in view.
  The Credential-Manager toolbar no longer runs off the edge.

### Security

- **Codec never reuses an encryption IV.** Swapping a result back to
  Encrypt used to keep the previous IV, so the next message could be
  encrypted with the same key and IV. With AES-GCM that exposes both
  messages. Encrypt now starts with a fresh random IV, and refuses a key and
  IV that already encrypted a different message. Decrypted text copied from
  Codec is cleared from the clipboard after 30 seconds.
- **Harder-to-abuse sign-in.** Wrong-code guesses are capped per email per
  day across all codes, as well as per IP; the limits are atomic, so
  parallel requests can't get past them; IPv6 addresses count per /64.
  Granting time-limited Premium no longer shortens a lifetime one, and the
  admin audit trail records the state before each change and the expected
  payment amount.
- **Dependencies patched.** fast-xml-parser 5.12.1 (two denial-of-service
  advisories in XML parsing) and, in the desktop app, serde_json 1.0.157,
  url 2.5.9, cookie 0.18.3 and rustix 1.1.6, each fixing a RustSec advisory.

## [1.6.0] — 2026-11-02

### Added

- **Codec, a new tool for encoding, decoding, hashing, encryption and
  inspection.** Base64, URL, hex and Unicode encoders and decoders; JSON
  minify and format that keep every digit of big numbers; SHA-256, SHA-512,
  MD5 and bcrypt (make a hash or check a password); AES-256 encryption with
  a passphrase or your own key, with every parameter shown; and inspectors
  for JWTs (decoded, never verified), JSON as a tree, hex dumps and Base64
  (which recognizes images, PDFs and archives). Results appear as you type,
  Swap turns an encoder into its decoder, and you can paste, open or drop
  files, search tools, pin favorites and use keyboard shortcuts. It all
  runs on your device: nothing you put in is sent or saved, and the
  passphrase and key are forgotten when you leave Codec.

### Changed

- **Windows installer on Tauri 2.12.3.** Before replacing an installed
  CoreTools it now finds the running app through Windows' Restart Manager
  and asks to close it, and it tidies up the previous version's uninstaller
  afterwards. Updating still always keeps your data.

## [1.5.0] — 2026-10-28

### Added

- **Getting ready for the Microsoft Store.** Releases can now also build a
  Microsoft Store package (MSIX) of the Windows app, once the Store listing's
  identity is set up (DEPLOYMENT.md, "Microsoft Store"). A copy installed
  from the Store is kept up to date by the Store, so it shows no update
  prompts, settings or banners of its own; About says where its updates come
  from. Uninstalling a Store copy deletes its data, so back up first. The
  website's installer works exactly as before.

## [1.4.0] — 2026-10-27

### Added

- **A real grammar checker in the Grammar-Polisher.** Spelling, grammar and
  style suggestions appear as you type, underlined in your text (red
  spelling, blue grammar, amber style), each with a short explanation and
  one-click fixes. Click an underlined word to jump to its suggestion; **Fix**
  applies every suggestion that has only one fix, and **Ctrl+Z** undoes any of
  them. **Ignore** a suggestion, or **add a word to your dictionary** (kept on
  this device) so names and product terms aren't marked as misspelled.
  Choose English (US, UK, Canada, Australia or India). The checker is
  [Harper](https://github.com/Automattic/harper), an open-source engine that
  runs on your device — nothing you type is sent anywhere. It loads the first
  time you type (a few seconds), and texts up to 20,000 characters are
  checked.
- **Rewrite tone:** Professional, Friendly or Concise, shown with every
  change highlighted before you use it.

### Changed

- **Email checks are suggestions now.** With "It's an email" on, a missing or
  casual greeting or sign-off, words in capitals, several exclamation marks
  and leftover placeholders like `[Name]` are suggested fixes you accept or
  ignore — nothing is rewritten unasked, and no `[Name]` is added for you.
- **Rewrites no longer change meaning or break links.** They never touch
  links, email addresses, code, @mentions or file names, keep line breaks,
  and no longer swap words for "fancier" ones ("buy more time" stays as it
  is). The Gen Z and Complete styles are replaced by Friendly and Concise.

### Removed

- The old built-in word lists for spelling and grammar (a few dozen fixed
  patterns), replaced by the checker above.

## [1.3.0] — 2026-10-21

### Security

- **Updates can't be swapped for an older build.** The in-app updater now
  installs only the build published for that exact version, after you
  confirm "Install and restart" in a dialog of the app itself.
- **Links ask before leaving the app.** Only CoreTools' own GitHub pages
  open without asking, and only without a query string. Every other link,
  Google's sign-in page included, opens after you confirm a dialog showing
  the link itself; your OK covers that exact link, not the whole site. The
  app's window can no longer be pointed at another site.
- **Files you pick are used only as you picked them.** A file chosen to open
  can't be written, and one chosen to save can't be read; saves are written
  safely (a crash never leaves half a file).
- **Lowering a protection asks for your password.** Turning off the reveal
  check or clipboard clearing, lengthening auto-lock, exporting accounts,
  rolling back to a snapshot and wiping the vault now ask for your master
  password — or Windows Hello, if you turned it on for the vault — every
  time. These settings are also sealed in the vault, so values planted on
  disk can't weaken them; if their sealed copy is missing or damaged, the
  stricter of the stored values and the defaults applies (a vault from
  before this version may find a lowered setting back at its default once).
- **Stronger exports.** The password-protected export now uses the vault's
  own key derivation (Argon2id) and ties each account's name to its secret,
  needs a strong password, and is the default. The extension-compatible
  format is labelled as the weak protection it is.
- **Imported accounts are checked.** QR codes, links and files with code
  settings no authenticator uses (say, 200 million digits) are refused.
- **Tamper-proofing the activity log.** A record planted into the log is
  reported instead of being sealed in, removed early records are detected,
  and changing the password records that a tampered log was restarted.
- Encrypted fields are now bound to their record, the unsalted hash of each
  2FA secret is no longer stored, the camera works only while the QR scanner
  is open, and backup files are refused before they could exhaust memory.
- **The update's version is read only from its signed part.** Before an
  in-app update downloads, its signature must have minisign's exact layout,
  and the version is taken only from the signed comment — an edited first
  line can no longer pass an older build off as a newer one.
- **The camera permission is never remembered.** WebView2 no longer saves
  the QR scanner's camera answer in its profile, and one saved by an earlier
  version is cleared at startup, so the camera is granted only while the
  scanner is open (and an old "deny" can't break it for good).
- **Saving keeps who can read a file** (macOS, Linux): a replaced file keeps
  its permissions, and a new one is readable by you only.
- **Disconnecting Google is reported honestly**: when Google doesn't confirm
  the access was removed (or the keychain can't be read), CoreTools says so
  and points to where to remove it, instead of reporting success.
- **The updater no longer unpacks zip archives.** CoreTools' updates are
  the installer and the AppImage themselves, so the support for Tauri v1's
  zipped update bundles — and the `zip` library with three known
  vulnerabilities (RUSTSEC-2026-0367, -0368, -0369) — is gone.
- The desktop app's async runtime is updated to Tokio 1.54.1, which fixes
  a race condition in Tokio 1.54.0's timers (RUSTSEC-2026-0384).
- **Every downloadable file is covered by the signed checksums.** A
  release's `SHA256SUMS.txt` — signed by the release workflow — now also
  lists the in-app update files and their signatures, not just the
  installers and the SBOM, so `sha256sum --check` verifies everything a
  release publishes.

### Added

- **Update now, inside the app.** When a new version is out, *Update now*
  downloads it, checks its signature, installs it and restarts CoreTools —
  with progress in the banner, and your data kept. Only updates signed by
  the CoreTools release process install. Until updates are signed (and for
  copies installed before this version) the button downloads the installer
  for your system directly, instead of opening the release page.
- **Undo for a deleted 2FA account**, and **local snapshots**: before a
  password change or a restore, CoreTools keeps a copy of the vault (the
  last five) that Settings can roll back to.
- **After a password change**, Settings offers to delete the older cloud
  backups and snapshots that still open with the old password.
- **Report a problem** in About: copy the diagnostics and the support address.

### Fixed

- **Two windows or browser tabs can't overwrite each other's changes.** When
  one window saves, the others read the vault again and stay unlocked
  (they lock only after a password change or rollback elsewhere); a change
  prepared from an out-of-date copy is refused with "try again" instead of
  being written. The desktop app runs only once (a second launch brings it
  to the front).
- **One damaged record no longer locks you out.** It is set aside and
  reported; the rest of the vault opens, and a password change keeps it.
- **Rolling back to a snapshot can't lock you out.** One from before a
  password change asks for the password it had then before changing
  anything, keeps your current settings, and the oldest snapshot can be
  restored too.
- **Undoing a deletion sticks**, even after the deletion reached a backup.
- **"Delete older copies" after a password change** backs up first without
  overriding another device's newer backup, and deletes nothing if that
  backup didn't go through.
- Opening a workbook with cells beyond Excel's last column, or scanning a
  document built to slow the secret check down, no longer hangs JSON-Studio.
- If the local data can't be opened (say, an older CoreTools is still open
  in another tab), the message says so and offers **Try again**.
- **Merging a backup keeps the newest version** of a login instead of the one
  already here, so a password changed on another device isn't reverted.
- **Deleting every account now protects the last full backup**, and a
  deletion and its record are written together.
- The browser version asks to keep its data and warns when the browser may
  clear it; copied secrets are cleared from the clipboard by default.
- A lock during a backup is no longer reported as an error; an over-large
  backup says so; update checks spread out and follow the release index's
  own pace.

- **A correct password is no longer called wrong.** When unlocking fails for
  another reason — the device running short of memory while deriving the
  key, say — CoreTools now reports that error instead of "Wrong password".
- **Recovered failures leave a trace.** Problems CoreTools works around on
  its own now appear under *About → Copy diagnostics* instead of
  disappearing. Examples: a saved order it can't read, an old backup
  version it couldn't delete, an activity-log entry it couldn't write.
  As before, the log holds error types only, never content.
- Undoing *Move to trash* now says so if the login couldn't be restored.
- **Saving works in more places.** A folder that accepts no new files (or
  one macOS privacy controls guard) gets the file overwritten in place
  instead of an error; on Windows, a save no longer fails while a virus
  scanner or OneDrive briefly holds the file; and .xlsx exports save where
  the app falls back to its slower internal messaging.
- Copying a secret, clearing the clipboard and reading or writing the
  diagnostics log no longer run on the window's thread, and keychain access
  no longer holds up the app's background work, so neither can freeze the
  window. Links open through Windows' own `rundll32` by its full path.

### Changed

- **No going back to an older version on the same data.** This version adds
  local snapshots to the vault's database; an older CoreTools then can't
  open it (it says so — nothing is lost). Keep an exported backup file if
  you might need to reinstall an older version.
- The Credential Manager's activity log now marks entries carried over from
  a log kept before 1.2 as "not verifiable", rather than vouching for them.
- Internal clean-up, no change in behaviour:
  - The Credential Manager screen is split into smaller components.
  - Backup-merge and record-sealing rules are shared, tested modules.
  - Drag-to-reorder is one implementation for space tabs, logins and 2FA
    accounts.

## [1.2.5] — 2026-10-15

### Added

- **Put your logins in your own order.** *Reorder* (next to the space tabs)
  lets you drag logins by their handle or move them with the arrows; every
  view — All, each space — shows them in that order. *Sort A–Z* goes back to
  alphabetical. New logins are added at the end. The order is encrypted with
  your vault and kept on this computer. Reordering pauses while a search or
  filter is active.

### Changed

- **Update notifications check about once an hour** (was every 6 hours), and
  also when you switch back to the app, so a new version shows up soon after
  it's published. Each check reads one small public file; nothing about you
  is sent.

## [1.2.4] — 2026-10-15

### Fixed

- **Installing an update no longer risks your saved data.** Installing a
  newer version over an older one ran the old version's uninstaller with its
  "Delete the application data" checkbox, which erased your Authenticator
  accounts and saved logins if ticked. The installer now asks you to close
  CoreTools, then removes the old version as an update: your data, settings
  and shortcuts are always kept, and no such choice is shown. This protects
  the update *from* any earlier version.
- **Uninstalling asks before erasing your data.** In a real uninstall,
  ticking "Delete the application data" now shows what it permanently
  erases, with *No* as the default.

## [1.2.3] — 2026-10-15

### Added

- **Hide the All tab in the Credential Manager.** Once every login is in a
  space, a *Show All* switch appears at the right of the space tabs; turn it
  off to see only your spaces. The choice is remembered on this computer. A
  login without a space (added, edited or restored) brings All back on its
  own, so no login can drop out of sight.
- **Order your spaces.** Drag a space tab onto another to move it there, or
  use the arrows in *Manage spaces*. All stays first. Renaming or removing
  a space keeps the rest of your order; a new space goes at the end. The
  order is encrypted with your vault and kept on this computer (backups
  carry each login's space, not the tab order).

### Fixed

- **Update notifications now actually notice new versions.** The app only
  looked once a day, and only when it was opened, so a release could go
  unnoticed for a day or more, and never while the app stayed open. It now
  checks when it opens and every few hours while it's open (at most every
  6 hours; a failed check retries after an hour). A new version shows as a
  banner with *Download* and *Later* (which hides it until the next
  version), besides the header pill. A found update is remembered across
  restarts.

## [1.2.1] — 2026-10-14

### Added

- **Spaces in the Credential Manager.** Split your logins into tabs such as
  Personal, Dev team or Organisation. Each login can be in one space, and
  All always lists every login. Create a space from the tab bar or while
  adding or editing a login; rename, merge or remove spaces under *Manage
  spaces* (removing one never deletes logins). The space is encrypted with
  the rest of the login's details and included in backups. Backups and
  logins from earlier versions open with no space, under All.

### Changed

- **Uninstalling on Windows with "Delete the application data" ticked now
  also signs this computer out of Google Drive backup.** The sign-in is kept
  in Windows Credential Manager, which uninstalling never touched, so a
  reinstall showed the account as still connected. A plain uninstall, and
  every update, still keep it. To also revoke access at Google, use
  *Disconnect* before uninstalling.

## [1.2.0] — 2026-10-13

### Upgrade notes

- **Your vault upgrades the first time you type your master password.** It
  takes about a second, once. Windows Hello keeps working.
- **No going back to 1.1 after that.** Earlier versions can't open an
  upgraded vault (they report a wrong password) and can't read backups made
  by this version (they say it was made by a newer version). If you might
  need an older version, export an encrypted backup file first.
- New master passwords need at least 12 characters and must not be easily
  guessed. An existing shorter one keeps working; you'll be asked to change it.

### Security

- **Stronger protection for the master password (Argon2id).** It now
  unlocks a random data key through Argon2id (64 MiB of memory per guess)
  instead of PBKDF2. A stolen backup costs an attacker far more per
  password guess, and password changes re-key everything.
- **Account and login names are encrypted on disk.** Issuers, account names,
  platforms, URLs, usernames, categories, owners and tags are sealed with
  the vault key. They're decrypted into memory only while unlocked.
- **Copied passwords and codes stay out of clipboard history.** The desktop
  app marks them so Windows clipboard history (Win+V), the Windows cloud
  clipboard and clipboard managers on macOS and Linux skip them.
- **Tamper-evident activity log.** Credential Manager events are encrypted
  and hash-chained. The log shows whether its integrity is verified, and can
  be exported for an auditor.
- **Windows Hello asks for the master password every 14 days**, so it isn't
  forgotten — you need it to restore a backup on a new device.
- **The vault refuses to change its key if any part of it isn't loaded**,
  instead of risking saved logins that could no longer be decrypted.
- **JSON-Studio keeps its recovery copy for 24 hours only.** It doesn't write
  one at all when the document looks like it holds a credential (cloud keys,
  tokens, private keys, password fields), and recovery can be switched off.
- **Releases are signed and gated.** `SHA256SUMS.txt` is signed with Sigstore
  (keyless; `SHA256SUMS.txt.sigstore.json`), and each release ships a
  CycloneDX SBOM covered by that signature. A release builds only commits
  already on `master`, its CHANGELOG notes must exist, and installers are
  code-signed as soon as signing credentials are configured. The website
  deploys from a `production` branch that CI moves only after its checks pass.

### Added

- **Encrypted backup files.** Each section's settings can export its data to
  a file and restore one. Files use the same end-to-end encryption as the
  Drive backups and work without Google — on any device, with your password.
- **Update notifications (opt-in, desktop).** Once a day, if you allow it,
  CoreTools reads the public release index and tells you when a newer version
  is out. Nothing is downloaded or installed automatically.
- **About & diagnostics** (click the version in the header). Copy a support
  report with versions, states and recent error causes — never names,
  secrets or account details. Errors are now recorded locally with their
  cause instead of a generic "network" message.
- **Deletions carry across devices.** Deleting an account or permanently
  deleting a login is remembered (as a one-way hash) and travels in the
  backup, so merging an older backup no longer brings it back, and a merge
  applies deletions made on your other devices.

### Changed

- **Each module now backs up separately to Google Drive.** Authenticator
  accounts are saved as `coretools-authenticator-<time>-<device>.json` and
  Credential Manager logins as `coretools-credmanager-<time>-<device>.json`.
  Each series has its own versions, conflict check and "pending" state.
  Adding a login no longer re-uploads your 2FA accounts, and a conflict in one
  module never pauses backups of the other. Older single-file backups appear
  under the Authenticator and restore its accounts.
- **A year of backup history.** Instead of only the newest 10 versions, each
  series keeps the newest 10, then one per hour for a day, one per day for a
  month and one per month for a year. The last version before a big shrink
  (a mass deletion) is always kept.
- **Gentler on Google's quota.** Automatic backups are combined into at most
  one every 5 minutes, and retries after an outage are spread out randomly
  instead of every copy retrying at the same moment.
- **Each section shows only its own things.** The Authenticator's settings
  show its backup status, versions, "Back up now", restore and delete; the
  Credential Manager's settings show its own. The Google connection is shared.
- **The cloud backup panel no longer shows the Drive folder path or file
  name**, and the "Open Google Drive settings" button is gone.
- **Faster start.** JSON-Studio's editor, the YAML validator and the grammar
  tool load the first time you open them; the startup bundle is a tenth of
  its former size.
- CI runs browser end-to-end tests, tests of the vault and backup state
  machines against a real IndexedDB, the Rust unit tests and a Windows build
  check. Patch updates from Dependabot merge automatically once CI passes.

### Fixed

- **Data saved by a newer version** now shows a clear message instead of a
  generic failure, and is never modified.
- **The website shows the version you actually download.** The download
  cards read the newest published release (`coretools/releases/latest.json`)
  instead of a version baked in at build time.
- **Google Drive "403" errors are told apart.** Full storage, rate limiting
  (retried automatically), a Workspace administrator's policy, and revoked
  permission each get their own message.
- **No more "http://tauri.localhost wants to use your cameras" prompt** in
  the Windows app. The app answers WebView2's camera request itself when you
  start the QR scanner, for the camera only.

## [1.1.0] — 2026-10-13

### Added

- **Credential Manager** (new tab): store platform logins — name, login URL,
  username, password, notes, category, owner and tags — in the same
  encrypted vault as the Authenticator (one master password / Windows Hello
  unlock). Passwords and notes are AES-256-GCM encrypted and decrypted only
  on demand. Features:
  - a table on desktop and cards on narrow windows;
  - eye toggle to show or hide passwords (auto-hides after 20 s);
  - one-click copy of username, password and URL, with toasts;
  - open the login page in your browser;
  - hover tooltips on every action;
  - search (platform, URL, username, tags) and filters (category, owner,
    creation date);
  - add, edit and delete; delete moves to a Trash with undo, restore, and
    automatic purge after 30 days;
  - a strong-password generator with a strength meter.
- **Security for credentials**: showing or copying a password asks for
  Windows Hello or the master password, then trusts the session for a
  minute (can be turned off in settings). A local **activity log** records
  every create, edit, delete, restore, password view and copy, and never
  logs secrets. Credentials are included in the end-to-end encrypted Google
  Drive backup and restore.
- Cloud backup panel redesign: status pill, last-backup / versions / encryption
  tiles, an automatic-backup switch, and where the backup lives in Google
  Drive (hidden app data → CoreTools, newest file name) with a button to open
  Drive settings.

### Fixed

- **Authenticator drag-to-reorder** works in the desktop app. Tauri's
  file-drop handling was swallowing the page's drag events on Windows, which
  also blocked dropping a QR image into Add Account. Reordering now follows
  the order on screen, so pinned accounts no longer send a dropped card to
  the wrong place.

## [1.0.1] — 2026-10-12

### Added

- **Google Drive backup is switched on in the desktop app.** Release builds
  now include CoreTools' Google sign-in client, so *Connect Google Account*
  and *Restore from Google Drive* work in the Authenticator. Builds before
  this one reported the feature as "not configured".
- **Privacy policy** at `/privacy.html`: what stays on your device, exactly
  what the optional Drive backup can access (your email and a hidden
  app-only folder), how it is encrypted, and how to disconnect or delete it.
  Linked from the website footer.

### Changed

- The website's Privacy section now describes the optional, end-to-end
  encrypted Drive backup instead of claiming the app never goes online.

## [1.0.0] — 2026-10-12

### Changed

- **Downloads now come from the public `jaychandra1/artifacts` repository**
  while the source stays private. Each version is published as release
  `coretools-v<version>` and kept forever. `coretools-latest` gives the
  website stable links that only a newer version can move, and a generated
  `coretools/releases/` index lists every version with SHA-256 checksums. The
  same repo can host other applications. An "Import old release" workflow
  publishes the last pre-0.2.0 build (0.1.0) into that history.

- **Honest connectivity badge.** The header badge now reflects each section.
  It reads **Offline** in every tool, and **Online · Drive backup** only on
  the Authenticator tab while Google Drive backup is connected. It also reads
  **Online · Syncing…** on any tab while a backup or sign-in is actually
  running. Previously it always said "Offline" with a "No network access"
  tooltip, which stopped being true once cloud backup existed.
- Docs: README, SECURITY.md (§1 network model, §3 command table, §8 cloud
  backup threat model and trade-offs), DEPLOYMENT.md (§4 Google OAuth client
  setup; no billing needed) and the Authenticator README now cover cloud
  backup.

## [0.3.0] — 2026-10-12

### Added — Authenticator: Google Drive backup & restore (desktop, opt-in)

- **Connect Google Account** in Authenticator settings (requires an
  encryption password). Every change is backed up automatically, debounced, to
  a hidden app-only Drive folder (`drive.appdata` scope).
- **End-to-end encrypted**: the whole vault, secrets *and* account names,
  order and pins, is sealed as one AES-256-GCM blob under the vault key, with
  the header bound as authenticated data. Google stores an opaque file.
- **Integrity checks** at every step: local self-check before upload, Drive
  MD5 verification after upload, and on restore the verifier, GCM tag, entry
  count, SHA-256 digest and per-record validation.
- **Restore** after a reinstall or on a new device: sign in, pick a version,
  enter the backup's password, verify with Windows Hello, then **merge**
  (never duplicates) or **replace** (rollback). Restores are atomic.
- **10 versions** kept for rollback; settings show account, status, last
  backup and last restore, with Backup now / Restore / Disconnect / Delete
  cloud backups.
- **Multi-device safety**: a newer backup from another device pauses
  automatic backup until you merge it or keep this device's data.
- **Resilient**: offline and Google-side failures retry with back-off and on
  reconnect; revoked access shows a reconnect banner.
- OAuth (PKCE, loopback redirect) and all HTTP run in Rust; the refresh token
  is stored in the OS keychain and never reaches the webview, whose CSP is
  unchanged. Release builds need a Google OAuth client (DEPLOYMENT.md §4);
  without one, the feature reports "not configured".

### Changed

- **One-row header**: tool tabs now share the top bar with the status badge
  and theme toggle (the "CoreTools" title row was removed — the window title
  carries the name), giving each tool more vertical space.
- Changing or removing the encryption password now writes the vault config
  and all entries in a single IndexedDB transaction (previously two), so an
  interruption can't leave them out of step.

## [0.2.0] — 2026-09-02

First versioned release. Everything before this shipped as untagged "0.1.0"
builds; those installers remain only in old git history.

### Fixed — data corruption (P0)

- **YML-Validator no longer corrupts ConfigMap/Secret payloads**: blank lines
  inside block-scalar values (nginx.conf, shell scripts, certificate chains)
  are preserved byte-for-byte; formatting normalization now applies only at
  document edges.
- **YML-Validator treats user data as opaque**: keys named `uid`,
  `generation`, `finalizers` etc., `null` values, and empty containers inside
  `data`/`labels`/`annotations`/`stringData`/… are never stripped. Tooling
  noise annotations are still removed, but only as direct children of a
  schema-level `annotations` map.

### Fixed — JSON Studio (P0)

- The Monaco editor is no longer disposed and recreated on every keystroke;
  cursor, scroll, find state and the **undo/redo stack** now survive typing.
  The same defect was fixed in the Diff view's side-by-side editor.

### Fixed — Authenticator security & privacy (P0)

- Locking (manual or idle auto-lock) now closes every open dialog. Previously
  an open Export dialog kept rendering plaintext-secret QR codes on top of the
  lock screen.
- The camera can no longer stay live after the Add-account dialog closes while
  a permission prompt is pending.
- Clipboard auto-clear no longer erases the clipboard when its contents cannot
  be verified — it only clears when the copied code is provably still there.

### Security — native layer & supply chain

- **File-dialog trust is now enforced in Rust**: dialogs are opened by the
  backend, issued paths are canonicalized and single-use, and the read/write
  commands refuse any other path. The webview's dialog capability was removed.
  `write_text_file` gained the previously missing 100 MiB size cap.
- Installers are now published to **GitHub Releases** by a tag-triggered
  workflow with pinned actions, an all-or-nothing publish gate, and a
  per-release `SHA256SUMS.txt` — binaries are no longer committed to git.
- CI now gates every push: svelte-check, 271 unit tests, production
  `npm audit`, version-drift check, `cargo clippy`.

### Added

- App version displayed in the header (and injected at build time from
  `package.json`, which is now the single version source — see
  `scripts/sync-version.mjs`).
- `LICENSE` (MIT), this changelog, Dependabot configuration, `.nvmrc` and an
  `engines` field.

## [0.1.0]

Initial development builds (Diff-Checker, YML-Validator, Grammar-Polisher,
Authenticator, JSON-Studio), distributed unversioned.
