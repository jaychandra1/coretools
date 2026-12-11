<script lang="ts">
  /**
   * Signed in without Premium: the plans, and paying for one. Payments go
   * straight to the developer (no payment provider): the buyer gets a
   * reference to quote, pays, and Premium turns on here by itself once the
   * payment is confirmed — this panel keeps checking while it waits.
   */
  import { onMount } from "svelte";
  import { account } from "../../premium/account.svelte";
  import { getPlatform } from "../../platform";
  import type { PaymentRequest, PlanCatalog } from "../../premium/types";

  let catalog = $state<PlanCatalog | null>(null);
  let pending = $state<PaymentRequest | null>(null);
  let loadError = $state("");
  let error = $state("");
  let busy = $state(false);
  let copied = $state(false);

  const snapshot = $derived(account.snapshot);

  async function load() {
    loadError = "";
    try {
      const [plans, payments] = await Promise.all([account.plans(), account.payments()]);
      catalog = plans;
      pending = payments.find((p) => p.status === "pending") ?? null;
    } catch (e) {
      loadError = e instanceof Error ? e.message : String(e);
    }
  }

  // onMount, not $effect: load() touches the store's request counter, which
  // an effect would track and re-run on.
  onMount(() => {
    load();
  });

  // While a payment is waiting, ask the server every minute (and when the
  // window regains focus) so Premium unlocks without the user doing anything.
  $effect(() => {
    if (!pending) return;
    const timer = setInterval(() => account.check(), 60_000);
    const onFocus = () => account.check();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  });

  async function choose(planId: PaymentRequest["plan"]) {
    busy = true;
    error = "";
    try {
      pending = await account.requestPayment(planId);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function copyReference() {
    if (!pending) return;
    try {
      await navigator.clipboard.writeText(pending.reference);
      copied = true;
      setTimeout(() => (copied = false), 2000);
    } catch {
      // Clipboard refused: the reference is on screen to type.
    }
  }

  function money(amount: string, currency: string): string {
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(Number(amount));
    } catch {
      return `${amount} ${currency}`;
    }
  }

  async function openPortal() {
    try {
      await account.openPortal();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  function formatDate(iso: string | null): string {
    return iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }) : "";
  }
</script>

<div class="upgrade">
  <p class="who">
    Signed in as <strong>{snapshot?.email}</strong>
    <button type="button" class="link" onclick={() => account.signOut()}>Sign out</button>
  </p>

  {#if snapshot?.status === "expired"}
    <p class="note warn">Your Premium ended{snapshot.expiresAt ? ` on ${formatDate(snapshot.expiresAt)}` : ""}. Renew to keep using it.</p>
  {:else if snapshot?.status === "revoked"}
    <p class="note warn">Premium was turned off for this account. If that's a mistake, get in touch from the account page.</p>
  {/if}

  {#if loadError}
    <p class="error" role="alert">{loadError}</p>
    <button type="button" onclick={load}>Try again</button>
  {:else if !catalog}
    <p class="muted">Loading plans…</p>
  {:else if pending}
    <div class="pay" aria-live="polite">
      <h3>Finish your payment</h3>
      <p>
        Pay <strong>{money(pending.amount, pending.currency)}</strong>
        ({pending.plan === "lifetime" ? "lifetime" : pending.plan === "year" ? "1 year" : "1 month"})
        and put this reference in the payment's note:
      </p>
      <div class="reference-row">
        <code class="reference">{pending.reference}</code>
        <button type="button" onclick={copyReference}>{copied ? "Copied" : "Copy"}</button>
      </div>
      {#if pending.paymentMethods.length}
        <dl class="methods">
          {#each pending.paymentMethods as method (method.label)}
            <dt>{method.label}</dt>
            <dd>
              {method.details}
              {#if method.url}
                <button type="button" class="link" onclick={() => getPlatform().openExternal(method.url!)}>Open</button>
              {/if}
            </dd>
          {/each}
        </dl>
      {:else}
        <p class="note">Payment details are on the account page.</p>
      {/if}
      {#if pending.note}<p class="muted small">{pending.note}</p>{/if}
      <p class="waiting">
        <span class="pulse" aria-hidden="true"></span>
        Waiting for the payment to be confirmed. Premium unlocks here automatically — nothing to type in.
      </p>
      <div class="actions">
        <button type="button" class="primary" onclick={() => account.check()} disabled={account.checking}>
          {account.checking ? "Checking…" : "Check now"}
        </button>
        <button type="button" onclick={openPortal}>Open account page</button>
        <button type="button" class="link" onclick={() => (pending = null)}>Choose another plan</button>
      </div>
    </div>
  {:else if catalog.plans.length === 0}
    <p class="note">Premium isn't on sale right now. Please check back soon.</p>
  {:else}
    <div class="plans">
      {#each catalog.plans as plan (plan.id)}
        <div class="plan" class:best={plan.id === "lifetime"}>
          <span class="plan-name">{plan.name}</span>
          <span class="price">{plan.priceLabel}</span>
          <button type="button" class="primary" disabled={busy} onclick={() => choose(plan.id)}>
            Upgrade
          </button>
        </div>
      {/each}
    </div>
    {#if catalog.contact}
      <p class="muted small">
        Team or enterprise?
        {#if catalog.contact.startsWith("mailto:")}
          <!-- The app opens only web links, so an email address is shown to copy. -->
          Write to <span class="contact">{decodeURIComponent(catalog.contact.slice(7).split("?")[0] ?? "")}</span>.
        {:else}
          <button type="button" class="link" onclick={() => getPlatform().openExternal(catalog!.contact)}>Get in touch</button>
        {/if}
      </p>
    {/if}
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</div>

<style>
  .upgrade {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .who {
    margin: 0;
    font-size: 13px;
    color: var(--text-muted);
  }
  h3 {
    margin: 0;
    font-size: 15px;
  }
  .plans {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 10px;
  }
  .plan {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--surface);
  }
  .plan.best {
    border-color: var(--accent);
  }
  .plan-name {
    font-size: 12.5px;
    color: var(--text-muted);
  }
  .price {
    font-size: 18px;
    font-weight: 700;
  }
  .pay {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px;
    border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
    border-radius: 10px;
    background: color-mix(in srgb, var(--accent) 6%, var(--surface));
  }
  .pay p {
    margin: 0;
  }
  .reference-row {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .reference {
    font-size: 18px;
    font-weight: 700;
    letter-spacing: 1px;
  }
  .methods {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 4px 14px;
    margin: 0;
    font-size: 13.5px;
  }
  .methods dt {
    color: var(--text-muted);
  }
  .methods dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .waiting {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
  }
  .pulse {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    animation: pulse 1.6s ease-in-out infinite;
    flex-shrink: 0;
  }
  @keyframes pulse {
    50% {
      opacity: 0.25;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .pulse {
      animation: none;
    }
  }
  .actions {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  .note {
    margin: 0;
    padding: 8px 10px;
    border-radius: var(--radius);
    background: var(--surface-2);
    font-size: 13px;
  }
  .note.warn {
    background: var(--removed-bg);
    color: var(--removed-fg);
  }
  .small {
    font-size: 12.5px;
    margin: 0;
  }
  .contact {
    color: var(--text);
    font-weight: 600;
    user-select: all;
  }
  .link {
    border: none;
    background: none;
    padding: 0;
    font: inherit;
    color: var(--accent);
    text-decoration: underline;
    cursor: pointer;
    margin-left: 4px;
  }
  .error {
    color: var(--removed-fg);
    background: var(--removed-bg);
    border-radius: var(--radius);
    padding: 8px 10px;
    margin: 0;
    font-size: 13px;
  }
</style>
