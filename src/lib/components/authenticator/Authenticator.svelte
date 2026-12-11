<script lang="ts">
  import { authStore } from "./store.svelte";
  import AccountCard from "./AccountCard.svelte";
  import LockScreen from "./LockScreen.svelte";
  import Modal from "./Modal.svelte";
  import AddAccountDialog from "./AddAccountDialog.svelte";
  import ImportDialog from "./ImportDialog.svelte";
  import ExportDialog from "./ExportDialog.svelte";
  import SettingsDialog from "./SettingsDialog.svelte";
  import RestoreDialog from "./RestoreDialog.svelte";
  import { cloudBackup } from "./cloud.svelte";
  import { previewImport, type ExportableEntry } from "../../core/authenticator/backup";
  import { compareDisplay } from "../../core/authenticator/order";
  import { clearSecretLater } from "../../secure-clipboard";
  import type { CloudBackupFile } from "../../core/authenticator/cloud-backup";
  import type { ParsedAccount } from "../../core/authenticator/types";
  import type { StoredEntry } from "../../core/authenticator/db";
  import { Sortable } from "../../sortable.svelte";
  import PasswordPrompt from "../credentials/PasswordPrompt.svelte";
  import type { RemovedEntry } from "./store.svelte";
  import { getPlatform } from "../../platform";

  // ---- lifecycle: init + activity tracking ---------------------------------
  // The shared clock (and with it the idle auto-lock) is owned by the store so
  // it keeps running while other tabs are open; only the activity listeners
  // are scoped to this section — interacting with the *authenticator* is what
  // resets its idle countdown.

  $effect(() => {
    authStore.init();
    cloudBackup.init();
    const touch = () => authStore.touch();
    window.addEventListener("pointerdown", touch);
    window.addEventListener("keydown", touch);
    return () => {
      window.removeEventListener("pointerdown", touch);
      window.removeEventListener("keydown", touch);
    };
  });

  // ---- search + "/" shortcut ----------------------------------------------

  let search = $state("");
  let searchInput: HTMLInputElement | undefined = $state();

  function onGlobalKeydown(event: KeyboardEvent) {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }
    event.preventDefault();
    searchInput?.focus();
  }

  const visibleEntries = $derived.by(() => {
    const query = search.trim().toLowerCase();
    return authStore.entries
      .filter(
        (entry) =>
          !query ||
          entry.issuer.toLowerCase().includes(query) ||
          entry.account.toLowerCase().includes(query),
      )
      .toSorted(compareDisplay); // same order drag-to-reorder acts on
  });

  // ---- toast + clipboard --------------------------------------------------

  let toast = $state("");
  /** Offered with the toast: put back the account just deleted (D-8). */
  let undo = $state<(() => void) | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  function showToast(message: string, onundo: (() => void) | null = null) {
    toast = message;
    undo = onundo;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast = "";
      undo = null;
    }, onundo ? 8000 : 2200);
  }

  // ---- "confirm it's you" before an export (S-9) --------------------------------

  let promptResolve = $state<((value: string | null) => void) | null>(null);

  function askPassword(): Promise<string | null> {
    return new Promise((resolve) => {
      promptResolve = (value) => {
        promptResolve = null;
        resolve(value);
      };
    });
  }

  function onCopied(code: string) {
    showToast("Copied!");
    // Clears ONLY if the clipboard still holds this code (see clearSecretLater).
    if (authStore.settings.clipboardClear) clearSecretLater(code);
  }

  // ---- dialogs --------------------------------------------------------------

  type Dialog = null | "add" | "import" | "export" | "settings" | "restore";
  let dialog = $state<Dialog>(null);
  /** Backup version the restore dialog should start on (conflict review). */
  let restorePreselect = $state<string | null>(null);

  /** An exported backup file to restore from instead of Drive (F-24). */
  let restoreFile = $state<{ file: CloudBackupFile; name: string } | null>(null);

  function openRestore(preselectId?: string) {
    restorePreselect = preselectId ?? null;
    restoreFile = null;
    dialog = "restore";
  }
  let editMode = $state(false);
  let renaming = $state<StoredEntry | null>(null);
  let deleting = $state<StoredEntry | null>(null);
  let renameIssuer = $state("");
  let renameAccount = $state("");
  /** Snapshots taken when a dialog opens — never computed reactively in the
   *  template, where a lock mid-render would throw or leak. */
  let exportEntries = $state<ExportableEntry[]>([]);
  let importExisting = $state<Array<{ secret: string; issuer: string; account: string }>>([]);

  // Locking must slam every dialog shut: an Export dialog left open would keep
  // rendering plaintext-secret QR codes on top of the lock screen.
  $effect(() => {
    if (authStore.locked) {
      dialog = null;
      renaming = null;
      deleting = null;
      exportEntries = [];
    }
  });

  function existingForDupCheck() {
    return authStore.entries.map((entry) => ({
      secret: authStore.secretOf(entry.id) ?? "",
      issuer: entry.issuer,
      account: entry.account,
    }));
  }

  function openImport() {
    importExisting = existingForDupCheck();
    dialog = "import";
  }

  /** Exports carry every secret, so they're confirmed first (S-9). */
  async function openExport() {
    try {
      await authStore.confirmUser(askPassword);
      exportEntries = authStore.exportables();
      dialog = "export";
    } catch (e) {
      const message = e instanceof Error ? e.message : "";
      if (message !== "canceled" && message !== "hello_canceled") {
        showToast(message || "Export unavailable");
      }
    }
  }

  async function handleAdd(accounts: ParsedAccount[]) {
    const preview = previewImport(existingForDupCheck(), accounts);
    await authStore.addAccounts(preview.fresh);
    const added = preview.fresh.length;
    const skipped = preview.duplicates.length;
    showToast(
      skipped > 0
        ? `Added ${added}, skipped ${skipped} duplicate${skipped === 1 ? "" : "s"}`
        : added === 1
          ? "Account added"
          : `Added ${added} accounts`,
    );
    dialog = null;
  }

  async function handleImport(accounts: ParsedAccount[]) {
    await authStore.addAccounts(accounts);
    showToast(`Imported ${accounts.length} account${accounts.length === 1 ? "" : "s"}`);
    dialog = null;
  }

  function startRename(entry: StoredEntry) {
    renaming = entry;
    renameIssuer = entry.issuer;
    renameAccount = entry.account;
  }

  /** A failed change's message for the toast. */
  function failure(e: unknown, fallback: string): string {
    return e instanceof Error && e.message ? e.message : fallback;
  }

  async function applyRename(event: SubmitEvent) {
    event.preventDefault();
    if (!renaming) return;
    try {
      await authStore.rename(renaming.id, renameIssuer, renameAccount);
    } catch (e) {
      showToast(failure(e, "Couldn't rename the account"));
      return;
    }
    renaming = null;
    showToast("Renamed");
  }

  async function applyDelete() {
    if (!deleting) return;
    let removed: RemovedEntry | null;
    try {
      removed = await authStore.remove(deleting.id);
    } catch (e) {
      showToast(failure(e, "Couldn't delete the account"));
      return;
    }
    deleting = null;
    showToast(
      "Account deleted",
      removed
        ? () => {
            toast = "";
            undo = null;
            authStore.restoreRemoved(removed).catch(() => showToast("Couldn't restore the account"));
          }
        : null,
    );
  }

  // ---- drag & drop reordering -----------------------------------------------

  const sortable = new Sortable<string>((dragged, target) => {
    authStore.reorder(dragged, target).catch(() => showToast("Couldn't save the order"));
  });

  // ---- banners ----------------------------------------------------------------

  const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;
  const showEncryptBanner = $derived(
    authStore.ready && !authStore.locked && !authStore.encrypted && authStore.entries.length > 0,
  );
  const showBackupBanner = $derived(
    authStore.ready &&
      !authStore.locked &&
      authStore.entries.length > 0 &&
      // A working cloud backup already covers what the reminder is about.
      !(cloudBackup.connected && cloudBackup.lastBackupAtOf("authenticator")) &&
      authStore.now - authStore.settings.backupReminderDismissedAt > THIRTY_DAYS,
  );
  /** This section's backup status (the Credential Manager's isn't shown here). */
  const cloudStatus = $derived(cloudBackup.statusOf("authenticator"));
  const cloudConflict = $derived(cloudBackup.conflictOf("authenticator"));
  /** Cloud states that need the user — everything else lives in Settings. */
  const cloudAttention = $derived(
    authStore.ready && !authStore.locked && cloudBackup.ready
      ? cloudStatus === "conflict" || cloudStatus === "reconnect" || cloudStatus === "error"
        ? cloudStatus
        : null
      : null,
  );
  const cloudIndicator = $derived.by(() => {
    switch (cloudStatus) {
      case "up-to-date":
        return { tone: "ok", label: "Cloud backup: up to date" };
      case "working":
        return { tone: "busy", label: "Cloud backup: working…" };
      case "pending":
        return { tone: "busy", label: "Cloud backup: changes waiting" };
      case "retrying":
        return { tone: "warn", label: "Cloud backup: offline, will retry" };
      default:
        return { tone: "warn", label: "Cloud backup needs attention" };
    }
  });
</script>

<svelte:window onkeydown={onGlobalKeydown} />

<div class="authenticator">
  {#if authStore.loadError}
    <div class="load-error" role="alert">
      <p>{authStore.loadError}</p>
      <button onclick={() => authStore.retryInit()}>Try again</button>
    </div>
  {:else if !authStore.ready}
    <p class="muted center">Loading…</p>
  {:else if authStore.locked}
    <LockScreen />
  {:else}
    <div class="toolbar">
      <div class="search-wrap">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          bind:this={searchInput}
          bind:value={search}
          placeholder="Search accounts (press / to focus)"
          aria-label="Search accounts"
        />
        {#if search}
          <button class="clear" onclick={() => (search = "")} aria-label="Clear search">✕</button>
        {/if}
      </div>

      <div class="toolbar-actions">
        <button class="primary" onclick={() => (dialog = "add")}>+ Add</button>
        <button onclick={openImport}>Import</button>
        <button onclick={openExport} disabled={authStore.entries.length === 0}>
          Export
        </button>
        <button
          class:active-toggle={editMode}
          onclick={() => (editMode = !editMode)}
          disabled={authStore.entries.length === 0}
        >
          {editMode ? "Done" : "Edit"}
        </button>
        {#if cloudBackup.connected}
          <button
            class="cloud-indicator tone-{cloudIndicator.tone}"
            onclick={() => (dialog = "settings")}
            title={cloudIndicator.label}
            aria-label={cloudIndicator.label}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M17.5 19H8a5 5 0 1 1 1.6-9.74A6 6 0 0 1 21 12.5 4.5 4.5 0 0 1 17.5 19z" />
            </svg>
            <span class="dot" aria-hidden="true"></span>
          </button>
        {/if}
        <button onclick={() => (dialog = "settings")} title="Settings" aria-label="Settings">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.09a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.09a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1z" />
          </svg>
        </button>
        {#if authStore.encrypted}
          <button onclick={() => authStore.lock()} title="Lock now" aria-label="Lock now">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <rect x="4" y="10" width="16" height="10" rx="2" />
              <path d="M8 10V7a4 4 0 0 1 8 0v3" />
            </svg>
          </button>
        {/if}
      </div>
    </div>

    {#if authStore.unreadableEntries > 0}
      <div class="banner warn" role="status">
        <span>
          {authStore.unreadableEntries === 1 ? "One account" : `${authStore.unreadableEntries} accounts`}
          couldn't be decrypted and {authStore.unreadableEntries === 1 ? "is" : "are"} hidden. The
          rest of the vault is fine — restore {authStore.unreadableEntries === 1 ? "it" : "them"}
          from a backup or a local snapshot in Settings.
        </span>
        <button onclick={() => (dialog = "settings")}>Settings</button>
      </div>
    {/if}

    {#if getPlatform().kind === "browser" && authStore.storagePersisted === false && authStore.entries.length > 0}
      <div class="banner warn" role="status">
        <span>
          This browser may clear its stored data when space runs low or after
          a while without visits. Export an encrypted backup file regularly
          (Settings → Backup file).
        </span>
        <button onclick={() => (dialog = "settings")}>Settings</button>
      </div>
    {/if}

    {#if authStore.weakPassword}
      <div class="banner warn" role="status">
        <span>
          Your master password is weaker than CoreTools now requires (12+
          characters, not easily guessed). It also protects your backups —
          please change it.
        </span>
        <button onclick={() => (dialog = "settings")}>Change password</button>
      </div>
    {/if}

    {#if showEncryptBanner}
      <div class="banner warn" role="status">
        <span>
          Your secrets are stored <strong>unencrypted</strong> on this device.
          Set an encryption password to protect them at rest.
        </span>
        <button onclick={() => (dialog = "settings")}>Set password</button>
      </div>
    {/if}

    {#if cloudAttention === "conflict"}
      <div class="banner info" role="status">
        <span>
          <strong>{cloudConflict?.deviceLabel || "Another device"}</strong>
          made a newer cloud backup. Automatic backups from here are paused
          until you merge it or keep this device's data.
        </span>
        <button onclick={() => openRestore(cloudConflict?.id)}>Review &amp; merge</button>
        <button onclick={() => (dialog = "settings")}>Options</button>
      </div>
    {:else if cloudAttention === "reconnect"}
      <div class="banner warn" role="status">
        <span>Cloud backup stopped: Google access was lost. Reconnect your account to resume.</span>
        <button onclick={() => (dialog = "settings")}>Reconnect</button>
      </div>
    {:else if cloudAttention === "error"}
      <div class="banner warn" role="status">
        <span>Cloud backup failed: {cloudBackup.lastError}</span>
        <button onclick={() => cloudBackup.backupNow({ series: ["authenticator"] })}>Try again</button>
      </div>
    {/if}

    {#if showBackupBanner}
      <div class="banner info" role="status">
        <span>
          Reminder: keep a backup of your secrets in a safe place — if this
          device's data is lost, so are your codes.
        </span>
        <button onclick={openExport}>Export backup</button>
        <button
          class="dismiss"
          aria-label="Dismiss backup reminder"
          onclick={() =>
            authStore.updateSettings({ backupReminderDismissedAt: Date.now() })}
        >
          ✕
        </button>
      </div>
    {/if}

    {#if authStore.entries.length === 0}
      <div class="empty">
        <p><strong>No accounts yet.</strong></p>
        <p class="muted">
          Add your first two-factor account by scanning a QR code, uploading a
          QR screenshot, entering the secret manually — or import an existing
          Authenticator extension backup.
        </p>
        <div class="empty-actions">
          <button class="primary" onclick={() => (dialog = "add")}>Add account</button>
          <button onclick={openImport}>Import backup</button>
          {#if cloudBackup.available}
            <button onclick={() => openRestore()}>Restore from Google Drive</button>
          {/if}
        </div>
      </div>
    {:else if visibleEntries.length === 0}
      <p class="muted center">No accounts match “{search}”.</p>
    {:else}
      <div class="list" role="list">
        {#each visibleEntries as entry (entry.id)}
          <AccountCard
            {entry}
            editMode={editMode && !search}
            oncopied={onCopied}
            onrename={startRename}
            ondelete={(e) => (deleting = e)}
            onfailed={(message) => showToast(message)}
            {sortable}
          />
        {/each}
      </div>
      {#if editMode && search}
        <p class="muted center small">Clear the search to reorder entries.</p>
      {/if}
    {/if}
  {/if}

  {#if toast}
    <div class="toast" role="status">
      {toast}
      {#if undo}<button class="undo" onclick={undo}>Undo</button>{/if}
    </div>
  {/if}
</div>

{#if promptResolve}
  <PasswordPrompt
    reason="Enter your master password to export your accounts."
    onsubmit={(pw) => promptResolve?.(pw)}
    oncancel={() => promptResolve?.(null)}
  />
{/if}

{#if !authStore.locked}
  {#if dialog === "add"}
    <AddAccountDialog onclose={() => (dialog = null)} onadd={handleAdd} />
  {:else if dialog === "import"}
    <ImportDialog
      existing={importExisting}
      onclose={() => (dialog = null)}
      onimport={handleImport}
    />
  {:else if dialog === "export"}
    <ExportDialog
      entries={exportEntries}
      onclose={() => (dialog = null)}
      ontoast={showToast}
    />
  {:else if dialog === "settings"}
    <SettingsDialog
      onclose={() => (dialog = null)}
      ontoast={showToast}
      onrestore={openRestore}
      onimportfile={(source) => {
        restoreFile = source;
        dialog = "restore";
      }}
    />
  {:else if dialog === "restore"}
    <RestoreDialog
      scope="authenticator"
      preselectId={restorePreselect}
      fromFile={restoreFile}
      onclose={() => (dialog = null)}
      ontoast={showToast}
    />
  {/if}
{/if}

{#if renaming && !authStore.locked}
  <Modal title="Rename account" onclose={() => (renaming = null)}>
    <form class="rename-form" onsubmit={applyRename}>
      <label>
        Issuer (service)
        <input bind:value={renameIssuer} placeholder="GitHub" />
      </label>
      <label>
        Account name
        <input bind:value={renameAccount} placeholder="user@example.com" />
      </label>
      <div class="modal-actions">
        <button type="button" onclick={() => (renaming = null)}>Cancel</button>
        <button
          class="primary"
          type="submit"
          disabled={!renameIssuer.trim() && !renameAccount.trim()}
        >
          Save
        </button>
      </div>
    </form>
  </Modal>
{/if}

{#if deleting && !authStore.locked}
  <Modal title="Delete account?" onclose={() => (deleting = null)}>
    <p>
      Delete <strong>{deleting.issuer || deleting.account}</strong>
      {#if deleting.issuer && deleting.account}({deleting.account}){/if}?
    </p>
    <p class="warn-text">
      You can undo it for a few seconds afterwards; then it's gone from this
      device. If two-factor authentication is still enabled on that service,
      you may be locked out — make sure you have another way to sign in first.
    </p>
    <div class="modal-actions">
      <button onclick={() => (deleting = null)}>Cancel</button>
      <button class="danger-btn" onclick={applyDelete}>Delete account</button>
    </div>
  </Modal>
{/if}

<style>
  .authenticator {
    max-width: 720px;
    margin: 0 auto;
  }
  .load-error {
    margin: 40px auto;
    max-width: 460px;
    padding: 14px 16px;
    border-radius: 10px;
    background: var(--removed-bg);
    color: var(--removed-fg);
    font-size: 13px;
    line-height: 1.5;
  }
  .load-error p {
    margin: 0 0 10px;
  }
  .center {
    text-align: center;
    padding: 40px 0;
  }
  .small {
    font-size: 12px;
    padding: 10px 0;
  }
  .toolbar {
    display: flex;
    gap: 10px;
    margin-bottom: 14px;
    flex-wrap: wrap;
  }
  .search-wrap {
    flex: 1;
    min-width: 220px;
    height: var(--control-h);
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 10px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
    color: var(--text-muted);
  }
  .search-wrap:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .search-wrap input {
    flex: 1;
    border: none;
    outline: none;
    background: transparent;
    color: var(--text);
    font-family: inherit;
    font-size: 13px;
    padding: 0;
  }
  .search-wrap .clear {
    border: none;
    background: transparent;
    padding: 2px 4px;
    color: var(--text-muted);
    font-size: 12px;
  }
  .toolbar-actions {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  /* Icon buttons too: the same height as the text ones and the search. */
  .toolbar-actions > button {
    height: var(--control-h);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .cloud-indicator {
    position: relative;
    display: inline-grid;
    place-items: center;
  }
  .cloud-indicator .dot {
    position: absolute;
    right: 5px;
    bottom: 5px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    border: 1.5px solid var(--surface);
    background: var(--text-muted);
  }
  .cloud-indicator.tone-ok .dot {
    background: var(--added-fg);
  }
  .cloud-indicator.tone-warn .dot {
    background: var(--danger);
  }
  .empty-actions {
    flex-wrap: wrap;
  }
  .toolbar-actions .active-toggle {
    border-color: var(--accent);
    color: var(--accent);
    font-weight: 600;
  }
  .banner {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    border-radius: 8px;
    font-size: 12.5px;
    margin-bottom: 12px;
  }
  .banner span {
    flex: 1;
  }
  .banner.warn {
    background: var(--removed-bg);
    color: var(--removed-fg);
    border: 1px solid color-mix(in srgb, var(--removed-fg) 30%, transparent);
  }
  .banner.info {
    background: var(--accent-soft);
    color: var(--text);
    border: 1px solid var(--border);
  }
  .banner button {
    flex: none;
    font-size: 12px;
    padding: 5px 10px;
  }
  .banner .dismiss {
    border: none;
    background: transparent;
    color: inherit;
    padding: 2px 6px;
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .empty {
    text-align: center;
    padding: 56px 24px;
    border: 1px dashed var(--border);
    border-radius: 12px;
  }
  .empty p {
    margin: 0 0 8px;
  }
  .empty .muted {
    max-width: 420px;
    margin: 0 auto 18px;
    font-size: 13px;
  }
  .empty-actions {
    display: flex;
    gap: 8px;
    justify-content: center;
  }
  .toast .undo {
    margin-left: 10px;
    border: none;
    background: transparent;
    color: inherit;
    font-weight: 700;
    text-decoration: underline;
    padding: 0;
  }
  .toast {
    position: fixed;
    bottom: 28px;
    left: 50%;
    transform: translateX(-50%);
    background: var(--text);
    color: var(--bg);
    padding: 8px 18px;
    border-radius: 20px;
    font-size: 13px;
    font-weight: 600;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
    z-index: 60;
    animation: toast-in 0.18s ease;
  }
  @keyframes toast-in {
    from {
      opacity: 0;
      transform: translate(-50%, 8px);
    }
    to {
      opacity: 1;
      transform: translate(-50%, 0);
    }
  }
  .rename-form {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .rename-form label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 12.5px;
    font-weight: 500;
  }
  .rename-form input {
    font-family: inherit;
    font-size: 13px;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
    color: var(--text);
  }
  .rename-form input:focus {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .modal-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 12px;
  }
  .warn-text {
    color: var(--danger);
    font-size: 12.5px;
  }
  .danger-btn {
    border-color: var(--danger);
    color: var(--danger);
    font-weight: 600;
  }
  .danger-btn:hover:not(:disabled) {
    background: var(--removed-bg);
  }
  @media (max-width: 560px) {
    .toolbar {
      flex-direction: column;
    }
    .toolbar-actions {
      justify-content: flex-end;
    }
  }
</style>
