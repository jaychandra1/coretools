<script lang="ts">
  /** The header's account button: sign in, or who's signed in and their Premium. */
  import { onMount } from "svelte";
  import { account } from "../../premium/account.svelte";
  import Modal from "../authenticator/Modal.svelte";
  import SignInForm from "./SignInForm.svelte";

  let open = $state(false);
  let error = $state("");

  onMount(() => {
    account.init();
  });

  const snapshot = $derived(account.snapshot);

  function formatDate(iso: string | null): string {
    return iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }) : "";
  }

  const planLabel = $derived.by(() => {
    if (!snapshot) return "";
    if (!account.premium) {
      return snapshot.status === "expired" ? "Premium expired" : snapshot.status === "revoked" ? "Premium revoked" : "Free plan";
    }
    switch (snapshot.interval) {
      case "lifetime":
        return "Premium — lifetime";
      case "year":
        return "Premium — yearly";
      case "month":
        return "Premium — monthly";
      default:
        return "Premium";
    }
  });

  async function openPortal() {
    error = "";
    try {
      await account.openPortal();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
</script>

{#if account.ready && account.available}
  <!-- Signed in it's an icon, so the header keeps its room for the tool
       tabs; the email is in the tooltip and the accessible name. -->
  <button
    class="account-button"
    class:icon={snapshot !== null}
    class:premium={account.premium}
    onclick={() => (open = true)}
    title={snapshot ? `${snapshot.email} · ${planLabel}` : "Sign in to CoreTools Premium"}
    aria-label={snapshot ? `Account: ${snapshot.email}` : undefined}
  >
    {#if snapshot}
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21a8 8 0 0 1 16 0" />
      </svg>
      {#if account.premium}<span class="star" aria-hidden="true">★</span>{/if}
    {:else}
      Sign in
    {/if}
  </button>
{/if}

{#if open}
  <Modal title={snapshot ? "Your account" : "Sign in"} onclose={() => (open = false)}>
    {#if snapshot}
      <dl class="facts">
        <dt>Email</dt>
        <dd>{snapshot.email}</dd>
        <dt>Plan</dt>
        <dd>
          {planLabel}
          {#if account.premium && snapshot.expiresAt} · until {formatDate(snapshot.expiresAt)}{/if}
        </dd>
        {#if snapshot.offline && account.premium && snapshot.validUntil}
          <dt>Offline</dt>
          <dd>Couldn't reach the server; Premium works offline until {formatDate(snapshot.validUntil)}.</dd>
        {/if}
      </dl>
      {#if account.checkError}<p class="note">{account.checkError}</p>{/if}
      {#if error}<p class="note">{error}</p>{/if}
      <div class="actions">
        <button onclick={() => account.check()} disabled={account.checking}>
          {account.checking ? "Checking…" : "Check Premium now"}
        </button>
        <button onclick={openPortal}>Manage account &amp; payments</button>
        <button
          class="danger"
          onclick={async () => {
            await account.signOut();
            open = false;
          }}
        >
          Sign out
        </button>
      </div>
      <p class="muted small">
        Signing out only affects Premium: your vault and everything else on
        this device stay as they are.
      </p>
    {:else}
      {#if account.notice}<p class="note">{account.notice}</p>{/if}
      <SignInForm onsignedin={() => (open = false)} />
      <p class="muted small">
        Premium belongs to your email — no license key. Your email is only
        used to sign you in and to check Premium.
      </p>
    {/if}
  </Modal>
{/if}

<style>
  .account-button {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 200px;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
  }
  .account-button.icon {
    height: 32px;
    min-width: 32px;
    padding: 0 8px;
    justify-content: center;
    gap: 3px;
    color: var(--text-muted);
  }
  .account-button.premium {
    color: var(--accent);
    border-color: color-mix(in srgb, var(--accent) 35%, transparent);
    background: var(--accent-soft);
  }
  .star {
    font-size: 10px;
  }
  .facts {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 6px 14px;
    margin: 0 0 12px;
  }
  .facts dt {
    color: var(--text-muted);
  }
  .facts dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 10px;
  }
  .danger {
    color: var(--removed-fg);
  }
  .note {
    padding: 8px 10px;
    border-radius: var(--radius);
    background: var(--surface-2);
    font-size: 13px;
  }
  .small {
    font-size: 12.5px;
  }
</style>
