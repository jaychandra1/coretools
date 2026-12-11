<script lang="ts">
  /**
   * Wraps a Premium tool. Opening it asks the account server whether the
   * signed-in email has Premium (account.ensureFresh); the tool renders
   * only when the answer — or a still-valid pass the server signed — says
   * so. Otherwise: what the tool does, the price, and sign-in or upgrade.
   *
   * This is the app's half of the check. The server's half is that nothing
   * it serves to a free account carries Premium (see server/API.md).
   */
  import { onMount, untrack, type Snippet } from "svelte";
  import { account, RECHECK_AFTER_MS } from "../../premium/account.svelte";
  import { PREMIUM_FEATURES, type PremiumFeature } from "../../premium/features";
  import type { PlanCatalog } from "../../premium/types";
  import { authStore } from "../authenticator/store.svelte";
  import SignInForm from "./SignInForm.svelte";
  import UpgradePanel from "./UpgradePanel.svelte";
  import VaultExport from "./VaultExport.svelte";

  let { feature, children }: { feature: PremiumFeature; children: Snippet } = $props();

  const info = $derived(PREMIUM_FEATURES[feature]);
  const others = $derived(
    Object.entries(PREMIUM_FEATURES)
      .filter(([key]) => key !== feature)
      .map(([, value]) => value.name)
      .join(" and "),
  );
  const access = $derived(account.access);

  let exporting = $state(false);
  let catalog = $state<PlanCatalog | null>(null);

  onMount(() => {
    account.ensureFresh();
    // A long session still notices a revoked or lapsed Premium.
    const timer = setInterval(() => account.ensureFresh(), RECHECK_AFTER_MS * 6);
    const onFocus = () => account.ensureFresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  });

  // The prices, for people not signed in yet (signed-in ones see the plans
  // in the upgrade panel).
  // (untrack: the request bumps the store's busy counter, which the effect
  // must not re-run on.)
  $effect(() => {
    if (access !== "signed-out" || catalog) return;
    untrack(() =>
      account.plans().then(
        (plans) => (catalog = plans),
        () => {},
      ),
    );
  });

  // Vault tools: is there data on this device to offer an export of?
  const holdsLocalData = $derived(
    info.holdsData && authStore.ready && (authStore.encrypted || authStore.entries.length > 0),
  );
  $effect(() => {
    if (info.holdsData && access !== "premium") untrack(() => authStore.init());
  });

  // Unlocking Premium while the export view is open goes straight to the tool.
  $effect(() => {
    if (access === "premium") exporting = false;
  });
</script>

{#if access === "premium"}
  {@render children()}
{:else if access === "loading" || access === "checking"}
  <div class="checking" role="status">
    <span class="spinner" aria-hidden="true"></span>
    Checking your Premium access…
  </div>
{:else if exporting && info.holdsData}
  <VaultExport scope={feature === "authenticator" ? "authenticator" : "credentials"} onclose={() => (exporting = false)} />
{:else}
  <div class="locked">
    <section class="pitch">
      <span class="badge"><span aria-hidden="true">★</span> Premium</span>
      <h2>{info.name}</h2>
      <p class="tagline">{info.tagline}</p>
      <ul class="benefits">
        {#each info.benefits as benefit (benefit)}
          <li>{benefit}</li>
        {/each}
      </ul>
      <p class="muted small">
        Premium also unlocks {others}. It belongs to your email — no license
        key, nothing to activate. Sign in with the same email on any device.
      </p>
      {#if access === "signed-out" && catalog && catalog.plans.length}
        <div class="prices" aria-label="Pricing">
          {#each catalog.plans as plan (plan.id)}
            <span class="price-chip">{plan.priceLabel}</span>
          {/each}
        </div>
      {/if}
    </section>

    <section class="action">
      {#if access === "unavailable"}
        <p class="note">
          Premium sign-in isn't available in this build of CoreTools. Use the
          release from the website or the Microsoft Store.
        </p>
      {:else if access === "signed-out"}
        <h3>Sign in to unlock</h3>
        {#if account.notice}<p class="note">{account.notice}</p>{/if}
        <SignInForm
          intro="Already bought Premium? Use the email you paid with — it unlocks automatically. New here? Sign in, then pick a plan."
        />
      {:else if access === "unreachable"}
        <h3>Can't check Premium right now</h3>
        <p class="note">{account.checkError}</p>
        <div class="row">
          <button type="button" class="primary" onclick={() => account.check()} disabled={account.checking}>
            {account.checking ? "Checking…" : "Try again"}
          </button>
          <button type="button" onclick={() => account.signOut()}>Sign out</button>
        </div>
      {:else}
        <h3>Upgrade to Premium</h3>
        <UpgradePanel />
      {/if}
    </section>

    {#if holdsLocalData}
      <section class="export-hint">
        <span>
          Your {feature === "authenticator" ? "2FA accounts" : "saved logins"} on this
          device are still yours. You can unlock the vault and export them at any time.
        </span>
        <button type="button" onclick={() => (exporting = true)}>Export my data</button>
      </section>
    {/if}
  </div>
{/if}

<style>
  .checking {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 60px 20px;
    color: var(--text-muted);
  }
  .spinner {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    border: 2px solid color-mix(in srgb, var(--accent) 25%, transparent);
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spinner {
      animation: none;
    }
  }
  .locked {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 20px;
    max-width: 980px;
    margin: 8px auto 0;
  }
  @media (max-width: 860px) {
    .locked {
      grid-template-columns: 1fr;
    }
  }
  section {
    padding: 20px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
  }
  .pitch {
    background: linear-gradient(
      160deg,
      color-mix(in srgb, var(--accent) 10%, var(--surface)),
      var(--surface) 60%
    );
  }
  .badge {
    display: inline-flex;
    gap: 5px;
    align-items: center;
    padding: 3px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 650;
    color: var(--accent);
    background: var(--accent-soft);
    border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  }
  h2 {
    margin: 12px 0 4px;
    font-size: 22px;
  }
  h3 {
    margin: 0 0 10px;
    font-size: 16px;
  }
  .tagline {
    margin: 0 0 12px;
    color: var(--text-muted);
  }
  .benefits {
    margin: 0 0 14px;
    padding-left: 20px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .prices {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .price-chip {
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--surface);
    font-weight: 600;
    font-size: 13px;
  }
  .small {
    font-size: 12.5px;
  }
  .note {
    margin: 0 0 10px;
    padding: 8px 10px;
    border-radius: var(--radius);
    background: var(--surface-2);
    font-size: 13px;
  }
  .row {
    display: flex;
    gap: 8px;
  }
  .export-hint {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 13px;
    padding: 12px 16px;
  }
  .export-hint span {
    flex: 1;
  }
</style>
