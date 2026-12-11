<script lang="ts">
  /**
   * Without Premium the Authenticator and Credential-Manager are locked, but
   * the data already on this device stays its owner's: they can unlock the
   * vault and take it out — as an encrypted backup file (opens in CoreTools
   * anywhere with the master password) or, for 2FA accounts, in the
   * Authenticator extension's format. Nothing else of the tools is reachable
   * from here.
   */
  import { onMount } from "svelte";
  import { authStore } from "../authenticator/store.svelte";
  import { cloudBackup } from "../authenticator/cloud.svelte";
  import LockScreen from "../authenticator/LockScreen.svelte";
  import ExportDialog from "../authenticator/ExportDialog.svelte";
  import PasswordPrompt from "../credentials/PasswordPrompt.svelte";
  import type { ExportableEntry } from "../../core/authenticator/backup";
  import type { BackupKind } from "../../core/authenticator/cloud-sync";
  import { getPlatform } from "../../platform";

  let { scope, onclose }: { scope: "authenticator" | "credentials"; onclose: () => void } = $props();

  const series: BackupKind = $derived(scope === "authenticator" ? "authenticator" : "credmanager");
  const what = $derived(scope === "authenticator" ? "2FA accounts" : "saved logins");

  let count = $state<number | null>(null);
  let note = $state("");
  let busy = $state(false);
  let exportEntries = $state<ExportableEntry[]>([]);
  let showExport = $state(false);
  let promptResolve = $state<((value: string | null) => void) | null>(null);

  onMount(() => {
    authStore.init();
  });

  $effect(() => {
    if (!authStore.ready || authStore.locked) {
      count = null;
      return;
    }
    authStore.seriesCount(series).then(
      (n) => (count = n),
      () => (count = null),
    );
  });

  // Locking slams the export shut, as in the tools themselves.
  $effect(() => {
    if (authStore.locked) {
      showExport = false;
      exportEntries = [];
    }
  });

  function askPassword(): Promise<string | null> {
    return new Promise((resolve) => {
      promptResolve = (value) => {
        promptResolve = null;
        resolve(value);
      };
    });
  }

  async function exportEncryptedFile() {
    note = "";
    busy = true;
    try {
      const { content } = await authStore.sealCloudBackup(
        { id: cloudBackup.config?.deviceId ?? "file-export", label: cloudBackup.deviceLabel },
        series,
      );
      const stamp = new Date().toISOString().slice(0, 10);
      if (await getPlatform().saveTextFile(`coretools-${series}-backup-${stamp}.json`, content)) {
        note = "Saved. It's encrypted with your master password — keep it somewhere safe.";
      }
    } catch (e) {
      note = e instanceof Error ? e.message : "Export failed";
    } finally {
      busy = false;
    }
  }

  /** Every secret leaves in this export, so it's confirmed first (S-9). */
  async function exportExtensionFormat() {
    note = "";
    try {
      await authStore.confirmUser(askPassword);
      exportEntries = authStore.exportables();
      showExport = true;
    } catch (e) {
      const message = e instanceof Error ? e.message : "";
      if (message !== "canceled" && message !== "hello_canceled") note = message || "Export unavailable";
    }
  }
</script>

<div class="vault-export">
  <button type="button" class="back" onclick={onclose}>← Back</button>

  {#if authStore.loadError}
    <p class="note" role="alert">{authStore.loadError}</p>
  {:else if !authStore.ready}
    <p class="muted">Loading…</p>
  {:else if authStore.locked}
    <LockScreen title="Unlock to export your data" />
  {:else}
    <section class="card">
      <h2>Export your {what}</h2>
      <p>
        Your data stays yours, with or without Premium.
        {#if count !== null}
          This device holds <strong>{count}</strong> {count === 1 ? what.replace(/s$/, "") : what}.
        {/if}
      </p>
      {#if count === 0}
        <p class="muted">There's nothing to export.</p>
      {/if}
      <div class="actions">
        <button
          type="button"
          class="primary"
          onclick={exportEncryptedFile}
          disabled={busy || count === 0 || !authStore.encrypted}
          title={authStore.encrypted ? "" : "This vault has no master password, so there's nothing to encrypt the file with — use the other export."}
        >
          {busy ? "Exporting…" : "Export encrypted backup file…"}
        </button>
        {#if scope === "authenticator"}
          <button type="button" onclick={exportExtensionFormat} disabled={count === 0}>
            Export for another authenticator…
          </button>
        {/if}
        {#if authStore.encrypted}
          <button type="button" onclick={() => authStore.lock()}>Lock</button>
        {/if}
      </div>
      {#if note}<p class="muted small" role="status">{note}</p>{/if}
      <p class="muted small">
        The encrypted file opens in CoreTools on any device with your master
        password{scope === "authenticator"
          ? "; the other export also imports into the Authenticator browser extension and other apps"
          : ""}.
      </p>
    </section>
  {/if}
</div>

{#if promptResolve}
  <PasswordPrompt
    reason="Enter your master password to export your accounts."
    onsubmit={(pw) => promptResolve?.(pw)}
    oncancel={() => promptResolve?.(null)}
  />
{/if}

{#if showExport && !authStore.locked}
  <ExportDialog
    entries={exportEntries}
    onclose={() => (showExport = false)}
    ontoast={(message: string) => (note = message)}
  />
{/if}

<style>
  .vault-export {
    max-width: 720px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .back {
    align-self: flex-start;
    border: none;
    background: none;
    padding: 0;
    color: var(--accent);
    cursor: pointer;
  }
  .card {
    padding: 18px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
  }
  h2 {
    margin: 0 0 8px;
    font-size: 17px;
  }
  .actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin: 12px 0 6px;
  }
  .small {
    font-size: 12.5px;
  }
  .note {
    padding: 8px 10px;
    border-radius: var(--radius);
    background: var(--removed-bg);
    color: var(--removed-fg);
  }
</style>
