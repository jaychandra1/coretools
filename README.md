# CoreTools

A lightweight, **offline-first** desktop toolkit by **JDG Initiates**, built
with **Tauri v2 + Svelte 5 + TypeScript**.

It bundles seven focused utilities:

1. **Diff-Checker** — compare two versions of a file, review each difference,
   choose which side to keep per-change, and export a merged file.
2. **YML-Validator** — validate a Kubernetes manifest, strip server-managed and
   redundant fields, and download a clean, apply-ready result.
3. **Grammar-Polisher** — spelling, grammar and style suggestions as you
   type, underlined in the text, each with an explanation and one-click
   fixes (powered by [Harper](https://writewithharper.com), which runs on
   the device). Plus an optional **rewrite** in a Professional, Friendly or
   Concise tone, and **email checks** for greetings, sign-offs and tone.
   Nothing you type leaves the app.
4. **Authenticator** — a full two-factor code generator compatible with the
   open-source [Authenticator browser extension](https://authenticator.cc):
   TOTP / HOTP / Steam Guard / Blizzard codes, QR scanning, and
   import/export of the extension's backup files (including encrypted ones).
   Secrets and account names are encrypted at rest with a password
   (Argon2id + AES-256-GCM),
   and the desktop build can optionally unlock with **Windows Hello**
   (fingerprint / face / PIN, TPM-backed) and back up to **Google Drive**,
   end-to-end encrypted, for restore after a reinstall or on a new device.
   See [SECURITY.md](./SECURITY.md) for the storage, unlock and backup model.
5. **Credential-Manager** — keep platform logins (URL, username, password,
   notes, category, owner, tags) in the same encrypted vault as the
   Authenticator, split into spaces (tabs such as Personal, Dev team or
   Organisation; All lists every login). It has a table/card view, an eye toggle and one-click copy
   (gated by Windows Hello or the master password; copies are kept out of
   clipboard history), open-login-page, search & filters, Trash with
   restore, a tamper-evident activity log, encrypted backup files, and its
   own series in the encrypted Google Drive backup.
6. **JSON-Studio** — a full JSON workbench: Monaco editor with live
   validation, tree editing, JSON Schema validation & generation, JSONPath /
   JMESPath explorers, side-by-side + semantic diff, JSON repair, OpenAPI
   linting, conversion to/from CSV / XML / YAML / Excel, code generation
   (TypeScript, C#, Java, Python, Go), an analytics dashboard, Web-Worker
   support for large files, and IndexedDB session recovery. See
   [src/lib/core/json-studio/README.md](./src/lib/core/json-studio/README.md).
7. **Codec** — encode, decode, hash, encrypt and inspect data:
   Base64, URL, hex and Unicode encoders and decoders, JSON minify/format
   (numbers kept exactly), SHA-256 / SHA-512 / MD5 / bcrypt, AES-256 with a
   passphrase (GCM, PBKDF2 600 000 rounds) or a raw key (GCM or CBC, with
   the parameters shown), a JWT decoder (no verification), a JSON tree
   viewer, hex dumps and a Base64 inspector that recognizes file types.
   Live output, Swap between encode and decode, files by drop or picker,
   tool search, pins and keyboard shortcuts. Everything runs on the device.

### Premium

Authenticator, Credential-Manager and Codec are **Premium**; the other tools
stay free. There are no license keys and nothing to activate: sign in with
your email (we email a one-time code) and Premium unlocks wherever you sign
in with that email — desktop or web. Locked vault tools still let you
unlock and export your data, so nobody is locked out of their own 2FA codes
or logins. Premium is checked with the CoreTools account server
([server/](./server/README.md)); a pass it signs keeps Premium working
offline for up to 30 days. Payments go directly to the developer, who
confirms them; Premium then turns on by itself.

The app ships with a premium dark/light theme (toggle in the header; the
choice is kept in memory only — never persisted) and self-hosted Inter
typography, so it makes zero network requests even for fonts.

Everything runs locally, and there is **no telemetry.** Signing in for
Premium (above) talks to the CoreTools account server — your email and
session only, never anything from the tools. Two more network features
exist, both opt-in and desktop only: the **Google Drive backup** for the
Authenticator and Credential Manager, which does nothing until you connect an
account and only ever uploads data encrypted on your device first; and
**update notifications**, which read one public release file about once an hour
if you allow it. The header badge reads **Offline**
in every tool, and **Online** only while that backup is connected or running,
or while the account server is being asked about Premium.
The three text tools keep everything in memory and write nothing to disk unless
you explicitly save it. Two tools are deliberate exceptions with their own
local IndexedDB databases: the **Authenticator** (its purpose is to keep your
2FA accounts — encrypted with AES-256-GCM once you set a password) and
**JSON-Studio** (crash/reload session recovery for the document you're
editing). See [SECURITY.md](./SECURITY.md) for the full privacy & security
model.

---

## Architecture

```
coretools/
├── src/                        # Frontend (Svelte 5 + TypeScript)
│   ├── App.svelte              # App shell + tab navigation
│   ├── main.ts                 # Entry point
│   ├── app.css                 # Design tokens + base styles (light/dark)
│   └── lib/
│       ├── core/               # Pure, platform-agnostic logic (unit-tested)
│       │   ├── diff.ts             # line diff + two-way merge engine
│       │   ├── diff.test.ts
│       │   ├── yaml-optimizer.ts   # safe K8s parse, validate & clean
│       │   ├── yaml-optimizer.test.ts
│       │   ├── writing/            # Grammar-Polisher engine
│       │   │   ├── issues.ts           # issues, fixes, Fix all, keeping them in place
│       │   │   ├── harper-lints.ts     # Harper's lints → issues (dialects)
│       │   │   ├── email-checks.ts     # greeting / sign-off / tone suggestions
│       │   │   ├── rewrite.ts          # Professional / Friendly / Concise tones
│       │   │   └── *.test.ts           # incl. the real Harper engine
│       │   ├── codec/              # Codec engine: bytes, text, hash, AES, inspectors, tools
│       │   ├── authenticator/      # 2FA engine (see its README.md)
│       │   │   ├── base32.ts           # RFC 4648 encode/decode
│       │   │   ├── otp.ts              # TOTP/HOTP/Steam/Blizzard (WebCrypto HMAC)
│       │   │   ├── otpauth.ts          # otpauth:// URI parse & build
│       │   │   ├── migration.ts        # Google Authenticator export decoding
│       │   │   ├── vault-crypto.ts     # AES-256-GCM vault primitives
│       │   │   ├── kdf.ts / vault-keys.ts  # Argon2id + data-key wrapping
│       │   │   ├── legacy-crypto.ts    # extension-backup (CryptoJS) compat
│       │   │   ├── backup.ts           # import/export formats + dedupe
│       │   │   ├── db.ts               # IndexedDB persistence
│       │   │   └── *.test.ts           # RFC vectors + round-trip tests
│       │   └── json-studio/        # JSON workbench engine (see its README.md
│       │       │                     and ARCHITECTURE.md)
│       │       ├── parse.ts / tree-edit.ts / json-diff.ts / repair.ts
│       │       ├── schema-infer.ts / validate.ts / openapi.ts / query.ts
│       │       ├── stats.ts / db.ts (session recovery)
│       │       ├── convert/            # CSV / XML / YAML / XLSX
│       │       ├── codegen/            # TS / C# / Java / Python / Go
│       │       ├── worker/             # large-file Web Worker + client
│       │       └── *.test.ts           # 97 unit tests
│       ├── writing/            # the checker's worker (Harper) + its client
│       ├── platform/           # Host abstraction (I/O boundary)
│       │   ├── types.ts            # Platform interface
│       │   ├── tauri.ts            # native dialogs + Rust commands
│       │   ├── browser.ts          # File API + blob download (dev/demo)
│       │   └── index.ts            # runtime detection
│       └── components/         # Reusable UI components
│           ├── FilePanel.svelte
│           ├── DiffViewer.svelte
│           ├── DiffChecker.svelte
│           ├── YamlOptimizer.svelte
│           ├── GrammarPolisher.svelte
│           ├── authenticator/      # Authenticator UI (list, dialogs, lock)
│           ├── codec/              # Codec UI (tabs, tool list, panes, JSON tree)
│           └── json-studio/        # JSON Studio UI (Monaco, panels, store)
├── src-tauri/                  # Native shell (Rust)
│   ├── src/lib.rs              # Two minimal, guarded I/O commands
│   ├── src/main.rs
│   ├── tauri.conf.json         # Window config + strict CSP
│   ├── capabilities/default.json  # Minimal permission set
│   ├── msix/AppxManifest.xml   # Microsoft Store package manifest
│   └── Cargo.toml
├── microsoftstore/             # Store listing art + screenshots (scripts/generate-store-art.mjs, store-screenshots.mjs)
└── examples/                   # Demo files
    ├── diff/                   # nginx.original.conf / nginx.modified.conf
    └── k8s/                    # messy-deployment.yaml / multi-document.yaml
```

**Separation of concerns**

- **Core logic** (`src/lib/core`) is pure, side-effect-free TypeScript. It has no
  knowledge of the DOM, of Tauri, or of files. This makes it fast, portable, and
  fully unit-testable (`npm test`).
- **The UI** (`src/lib/components`) only renders state and calls into core logic.
- **The platform layer** (`src/lib/platform`) is the *only* code that touches
  files, and it does so exclusively through user-initiated dialogs.
- **The Rust backend** (`src-tauri`) exposes just two guarded commands
  (read/write a user-selected text file). No business logic lives there.

---

## Prerequisites

- **Node.js** ≥ 18
- **Rust** (stable) + Cargo — required only to run/build the native desktop app.
  Install via <https://rustup.rs>. See the Tauri v2 prerequisites for the
  platform-specific system dependencies (WebView2 on Windows, etc.).

> You can develop and test the entire frontend (both features + the test suite)
> **without Rust** — see "Browser preview" below.

## Getting started

```bash
npm install
```

### Run the full desktop app (requires Rust)

```bash
npm run tauri dev      # dev build with hot reload
npm run tauri build    # production bundle (installer / executable)
```

> **Icons:** `tauri build` expects the icon files listed in
> `src-tauri/tauri.conf.json`. Generate a set from any square PNG with:
> ```bash
> npm run tauri icon path/to/logo.png
> ```

### Browser preview (no Rust needed)

The UI runs in a normal browser via Vite. File loading uses the browser File
API and "save" triggers a download — behaviourally identical to the desktop
flow, and handy for quick demos.

```bash
npm run dev            # http://localhost:1420
```

### Quality checks

```bash
npm test               # run the unit test suite (Vitest)
npm run check          # type-check .ts and .svelte with svelte-check
```

---

## Using the tools

### File Difference Checker

1. Load a file into **Original (left)** and another into **Modified (right)**
   (or paste directly).
2. Click **Compare**. Each differing region becomes a numbered change.
3. For each change, choose **Keep original** or **Keep modified**. Use the bulk
   buttons to accept one side everywhere.
4. Click **Save merged file…** to export the result.

Try it with `examples/diff/nginx.original.conf` and
`examples/diff/nginx.modified.conf`.

### YML-Validator

1. Load or paste a Kubernetes manifest (single- or multi-document).
2. Click **Optimize**. The full rule set, in order:

   **Input sanitation**
   - Non-YAML noise stripped before parsing: Markdown code fences,
     shell prompts (`$ kubectl …`), and heredoc wrappers (`cat <<EOF` / `EOF`).

   **Field-name correction** (fixes `kubectl apply` strict-decoding rejections)
   - Wrong-cased field names renamed to the canonical camelCase form the API
     expects (`serviceaccount` → `serviceAccountName`, `imagepullsecrets` →
     `imagePullSecrets`, `mountpath` → `mountPath`, ~150 known fields).
   - Deprecated aliases upgraded (`serviceAccount` → `serviceAccountName`).
   - A misspelled field that duplicates an existing canonical one is dropped.
   - User-data maps are never touched: keys under `labels`, `annotations`,
     `data`, `stringData`, `binaryData`, `matchLabels`, `nodeSelector`,
     `limits`, and `requests` are data, not schema fields.

   **Mandatory-field repair** (defaults are added only when missing — existing
   values are never overwritten, and every addition is logged)
   - `apiVersion` inferred from `kind` for ~30 standard kinds
     (Deployment → `apps/v1`, Ingress → `networking.k8s.io/v1`, …).
   - `metadata.name` defaulted to `unnamed-<kind>` (rename before applying).
   - Workloads (Deployment/StatefulSet/DaemonSet/ReplicaSet):
     `spec.template` (minimal pod template with a placeholder image),
     `spec.template.metadata.labels`, and `spec.selector.matchLabels` set to
     match the template labels. StatefulSet also gets `spec.serviceName`.
   - Job: minimal `spec.template` with `restartPolicy: Never`.
   - Service: `spec.selector` (`app: <name>`) and `spec.ports`
     (port 80) defaults.

   **Cleanup**
   - **Strip annotations** (optional, checkbox next to Optimize — off by
     default): removes every `metadata.annotations` block, top-level and pod
     template. Kept by default because annotations are often functional
     (observability injection, ingress behavior, GitOps hints).
   - Server-managed fields removed (`creationTimestamp`, `resourceVersion`,
     `uid`, `selfLink`, `generation`, `managedFields`, `finalizers`).
   - Cluster-reconciled top-level `status` block removed.
   - Tooling annotations removed
     (`kubectl.kubernetes.io/last-applied-configuration`,
     `deployment.kubernetes.io/revision`).
   - `null` values and empty maps/arrays removed.

   **Schema validation** (after repair, so errors mean “could not fix”)
   - Required scaffolding: `apiVersion`, `kind`, `metadata.name`.
   - Workloads: `spec.selector` and `spec.template` present, and
     `selector.matchLabels` actually matches the template labels.
   - Service: `spec.ports` present.

   **Canonical formatting**
   - Conventional key order (`apiVersion`, `kind`, `metadata`, `spec`;
     `replicas`, `selector`, `template` inside workload specs; `metadata`
     before `spec` in pod templates), 2-space indent, no blank lines, one
     `---` separator per document.

3. Review the **Changes applied** list (every removal *and* addition is logged
   with a reason), then **Copy** the result or **Download…** it as a file.

Try it with `examples/k8s/messy-deployment.yaml` and
`examples/k8s/multi-document.yaml`.

### Grammar-Polisher

Type or paste text (up to 20,000 characters). Suggestions appear as you
type: problems are underlined in the text — red for spelling, blue for
grammar and punctuation, amber for style, violet for email conventions —
and listed beside it with an explanation.

- **Fix** — click a suggestion to apply it. Only that word or phrase
  changes; **Ctrl+Z** undoes it. **Fix N** applies every suggestion that has
  exactly one possible fix.
- **Ignore** hides a suggestion (and the same one elsewhere in the text).
  **Add to dictionary** stops a name or product term from being marked as
  misspelled; your dictionary is kept on this device only.
- **Click an underlined word** to jump to its suggestion, or click a
  suggestion to see where it is.
- **English (US / UK / Canada / Australia / India)** — spelling and usage
  follow the chosen dialect.

The checker is [Harper](https://github.com/Automattic/harper) (Apache-2.0),
an open-source grammar engine compiled to WebAssembly. It runs in the app's
own background worker, so typing stays smooth, and loads the first time you
type (a few seconds; about 8 MB compressed in the browser version).

**Rewrite tone** shows your text rewritten, with every change highlighted,
and **Use this version** replaces it (one Ctrl+Z undoes it):

| Tone | What changes |
| --- | --- |
| Professional | chat shorthand spelled out (`pls` → `please`, `asap` → `as soon as possible`), contractions expanded, casual openers (`hey`) made formal |
| Friendly | contractions (`do not` → `don't`), plain words for stiff phrases (`at your earliest convenience` → `when you get a chance`) |
| Concise | filler words cut (`basically`, `really`), wordy phrases shortened (`in order to` → `to`, `due to the fact that` → `because`) |

Rewrites are deliberately conservative: they never touch links, email
addresses, `code`, @mentions, file names or line breaks, and never swap a
word for one that could change the meaning.

**It's an email** adds email conventions to the suggestions: a missing or
casual greeting or sign-off (`hey` → `Hi`, `cheers` → `Best regards`),
words in capitals that read as shouting (acronyms like `EOD` and `KPI` are
fine), several exclamation marks, and placeholders like `[Name]` left in.

### Authenticator

1. **Add accounts** — scan a QR code with the camera, upload/paste a QR
   screenshot, or enter the Base32 secret manually. `otpauth://` URIs and
   Google Authenticator export QRs (`otpauth-migration://`) are both
   understood.
2. **Use codes** — codes tick from a shared timer with a countdown ring;
   click a code to copy it (optional 30 s clipboard auto-clear). Press **/**
   to jump to search. **Edit** mode enables rename, delete, pin-to-top and
   drag-to-reorder.
3. **Encrypt** — set an encryption password in Settings (independent of
   anything else). Secrets are then stored AES-256-GCM-encrypted, and the
   section locks on load and after a configurable idle timeout. Without a
   password, secrets are stored unencrypted and a persistent warning is shown.
4. **Import / Export** — round-trips the Authenticator browser extension's
   JSON backups (plaintext *and* password-encrypted), otpauth URI lists, a
   modern encrypted format (this app only), and per-account QR codes with a
   print-all view. Imports show a preview and skip duplicates; exports are
   generated entirely on-device.
5. **Back up to Google Drive** (desktop) — in Settings, set an encryption
   password, then **Connect Google Account**. Every change is then backed up
   automatically, end-to-end encrypted with that password, into a hidden
   app-only folder in your Drive. A year of versions is kept (the newest 10,
   then hourly, daily and monthly). Settings shows
   the account, status and last backup, with **Backup now**, **Restore
   backup**, **Disconnect** and **Delete cloud backups**. After a reinstall or
   on a new device, choose **Restore from Google Drive**, sign in, and enter
   the same password; Windows Hello verifies you before anything is restored.
   If two devices back up to one account, the app asks you to merge rather
   than overwrite. Release builds need a Google OAuth client — see
   [DEPLOYMENT.md](./DEPLOYMENT.md#4-cloud-backup-google-sign-in-setup).

See [src/lib/core/authenticator/README.md](./src/lib/core/authenticator/README.md)
for the feature's full design and security notes.

### JSON-Studio

1. **Edit** — the Monaco editor validates as you type (status bar + red
   squiggles). Toolbar: **Format / Minify / Sort keys / Repair**, indent
   selection, Open/Save. Shortcuts: `Ctrl+Shift+F/M/S/R`, `Alt+1…9` to switch
   tools (full list behind the `?` button).
2. **Explore** — **Tree** for inline structural editing; **Query** for
   JSONPath and JMESPath with per-match pointers; **Analytics** for node,
   type, depth and key statistics.
3. **Verify** — **Schema** validates against JSON Schema (or generates one
   from the document); **OpenAPI** lints 3.0/3.1/Swagger 2.0 documents (JSON
   or YAML); **Diff** compares against a pasted version side-by-side plus a
   formatting-independent semantic changelist.
4. **Transform** — **Convert** to/from CSV, XML, YAML and Excel;
   **Codegen** emits TypeScript, C#, Java, Python or Go types from the
   document.

Documents ≥ 1 MB are processed in a Web Worker so the UI stays responsive,
and the session autosaves locally for crash recovery (restore/discard banner
on return). See
[src/lib/core/json-studio/README.md](./src/lib/core/json-studio/README.md)
and [ARCHITECTURE.md](./src/lib/core/json-studio/ARCHITECTURE.md).

---

## Testing

The core logic is covered by unit tests (`npm test`): the diff/merge engine,
the YAML optimizer, and the Grammar-Polisher (fixes, Fix all, tone rewrites,
email checks — and the real Harper engine on correct and incorrect text),
including validation and safe-parsing edge cases. The
Authenticator engine is tested against the official RFC 4226/6238 test
vectors, Google-migration payload fixtures, and full backup round-trips
(plaintext and encrypted). JSON Studio's engine has 97 tests covering
parsing/positioned errors, tree edits, schema inference + validation,
OpenAPI rules, JSONPath/JMESPath, semantic diff, repair, stats, all four
format conversions (including a real .xlsx zip round-trip), and all five
code generators.

## License

MIT.
