<script lang="ts">
  /**
   * Email sign-in with a one-time code. No password and no license key:
   * the email IS the account, and Premium follows it.
   */
  import { account } from "../../premium/account.svelte";
  import { focusOnMount } from "../../focus";

  let {
    intro = "Use the email you paid with (or will pay with). We'll email you a 6-digit code.",
    onsignedin,
  }: {
    intro?: string;
    onsignedin?: () => void;
  } = $props();

  let step = $state<"email" | "code">("email");
  let email = $state("");
  let code = $state("");
  let busy = $state(false);
  let error = $state("");
  let resendAt = $state(0);
  let now = $state(Date.now());

  $effect(() => {
    if (step !== "code") return;
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });

  const resendIn = $derived(Math.max(0, Math.ceil((resendAt - now) / 1000)));

  async function sendCode(event?: SubmitEvent) {
    event?.preventDefault();
    if (busy || !email.trim()) return;
    busy = true;
    error = "";
    try {
      await account.requestCode(email.trim());
      step = "code";
      code = "";
      resendAt = Date.now() + 30_000;
      now = Date.now();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function verify(event: SubmitEvent) {
    event.preventDefault();
    if (busy || code.trim().length !== 6) return;
    busy = true;
    error = "";
    try {
      await account.verifyCode(email.trim(), code.trim());
      onsignedin?.();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      if (/expired|new one/.test(error)) step = "email";
    } finally {
      busy = false;
    }
  }

  function onCodeInput(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    code = input.value.replace(/\D/g, "").slice(0, 6);
    input.value = code;
  }
</script>

<div class="sign-in">
  {#if step === "email"}
    <form onsubmit={sendCode}>
      <p class="muted">{intro}</p>
      <label for="premium-email">Email</label>
      <div class="row">
        <input
          id="premium-email"
          type="email"
          autocomplete="email"
          placeholder="you@example.com"
          bind:value={email}
          disabled={busy}
          {@attach focusOnMount}
        />
        <button class="primary" type="submit" disabled={busy || !email.trim()}>
          {busy ? "Sending…" : "Email me a code"}
        </button>
      </div>
    </form>
  {:else}
    <form onsubmit={verify}>
      <p class="muted">
        We sent a 6-digit code to <strong>{email.trim()}</strong>. It works for 10 minutes.
      </p>
      <label for="premium-code">Code</label>
      <div class="row">
        <input
          id="premium-code"
          class="code"
          inputmode="numeric"
          autocomplete="one-time-code"
          maxlength="6"
          value={code}
          oninput={onCodeInput}
          disabled={busy}
          {@attach focusOnMount}
        />
        <button class="primary" type="submit" disabled={busy || code.length !== 6}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </div>
      <p class="small">
        <button type="button" class="link" onclick={() => ((step = "email"), (error = ""))}>
          Use a different email
        </button>
        ·
        <button type="button" class="link" disabled={resendIn > 0 || busy} onclick={() => sendCode()}>
          {resendIn > 0 ? `Send a new code in ${resendIn}s` : "Send a new code"}
        </button>
      </p>
    </form>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</div>

<style>
  .sign-in form {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .sign-in p {
    margin: 0 0 6px;
  }
  label {
    font-size: 12.5px;
    color: var(--text-muted);
  }
  .row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .row input {
    flex: 1 1 200px;
    min-width: 0;
  }
  .code {
    font-size: 20px;
    letter-spacing: 6px;
    text-align: center;
    max-width: 200px;
  }
  .small {
    font-size: 12.5px;
    margin-top: 4px;
  }
  .link {
    border: none;
    background: none;
    padding: 0;
    font: inherit;
    color: var(--accent);
    text-decoration: underline;
    cursor: pointer;
  }
  .link:disabled {
    color: var(--text-muted);
    text-decoration: none;
    cursor: default;
  }
  .error {
    color: var(--removed-fg);
    background: var(--removed-bg);
    border-radius: var(--radius);
    padding: 8px 10px;
    margin-top: 8px;
    font-size: 13px;
  }
</style>
