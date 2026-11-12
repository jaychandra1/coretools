/**
 * The signed-in account and its Premium access, for the whole UI.
 *
 * The account server is the judge: opening a Premium tool asks it
 * (GET /api/user/premium-status, through the platform's account bridge),
 * reusing an answer only for a few minutes. The one local stand-in is the
 * pass the server signed, which keeps a Premium account working offline
 * until the pass expires — and lets a tool open at once while the server is
 * asked, instead of after a round trip. If the server then says no, the tool
 * closes.
 */

import { getPlatform } from "../platform";
import { accountErrorToken, describeAccountError } from "./errors";
import type {
  AccountBridge,
  AccountSnapshot,
  BillingInterval,
  PaymentRequest,
  PlanCatalog,
} from "./types";

/** A server answer younger than this is reused when a Premium tool opens. */
export const RECHECK_AFTER_MS = 5 * 60 * 1000;
/** At most one attempt this often, so an offline device doesn't hammer. */
const MIN_ATTEMPT_GAP_MS = 15 * 1000;
const PLANS_TTL_MS = 10 * 60 * 1000;

/**
 * Developer builds only (`npm run dev` with VITE_PREMIUM_DEV_UNLOCK=1):
 * treat Premium as on, to work on the Premium tools without an account
 * server. `import.meta.env.DEV` is false in every production build, which
 * removes this entirely.
 */
const DEV_UNLOCK = import.meta.env.DEV && import.meta.env.VITE_PREMIUM_DEV_UNLOCK === "1";

/** What a Premium tool shows. */
export type Access =
  | "loading"
  | "unavailable" // no account server in this build
  | "signed-out"
  | "checking" // asking the server, with no valid pass to go on meanwhile
  | "premium"
  | "locked" // signed in, no Premium
  | "unreachable"; // the server can't be reached and there's no valid pass

export class AccountStore {
  readonly #bridge: () => AccountBridge | undefined;
  #init: Promise<void> | null = null;
  #inflight: Promise<void> | null = null;
  /** When the server last answered, this session (ms). Never persisted. */
  #verifiedAt = 0;
  #lastAttempt = 0;
  #plans: { at: number; catalog: PlanCatalog } | null = null;

  available = $state(false);
  ready = $state(false);
  snapshot = $state<AccountSnapshot | null>(null);
  checking = $state(false);
  /** Why the last check failed, when it left no way in (no valid pass). */
  checkError = $state("");
  /** Shown once after the server ended the session. */
  notice = $state("");
  /** Requests in flight to the account server (the connectivity badge). */
  busy = $state(0);

  constructor(bridge: () => AccountBridge | undefined = () => getPlatform().account) {
    this.#bridge = bridge;
  }

  get signedIn(): boolean {
    return this.snapshot !== null;
  }

  /** Premium, by the server's latest answer or a still-valid signed pass. */
  get premium(): boolean {
    if (DEV_UNLOCK) return true;
    const snapshot = this.snapshot;
    if (!snapshot?.premium) return false;
    if (!snapshot.offline && this.#verifiedAt > 0) return true;
    return snapshot.validUntil !== null && Date.parse(snapshot.validUntil) > Date.now();
  }

  get access(): Access {
    if (DEV_UNLOCK) return "premium";
    if (!this.ready) return "loading";
    if (!this.available) return "unavailable";
    if (!this.snapshot) return "signed-out";
    if (this.premium) return "premium";
    if (this.checking) return "checking";
    if (this.checkError) return "unreachable";
    // Signed in, not Premium as far as we know — but only the server's
    // answer settles "locked"; until one arrives this session, keep asking.
    return this.#verifiedAt > 0 ? "locked" : "checking";
  }

  #track<T>(promise: Promise<T>): Promise<T> {
    this.busy++;
    return promise.finally(() => {
      this.busy--;
    });
  }

  init(): Promise<void> {
    this.#init ??= (async () => {
      const bridge = this.#bridge();
      try {
        this.available = bridge ? await bridge.available() : false;
        this.snapshot = this.available && bridge ? await bridge.status() : null;
      } catch {
        this.snapshot = null;
      } finally {
        this.ready = true;
      }
    })();
    return this.#init;
  }

  /** Ask the server unless it answered recently. Called when a Premium tool opens. */
  async ensureFresh(): Promise<void> {
    await this.init();
    if (!this.snapshot) return;
    const now = Date.now();
    if (now - this.#verifiedAt < RECHECK_AFTER_MS) return;
    if (now - this.#lastAttempt < MIN_ATTEMPT_GAP_MS && !this.checkError) return;
    await this.check();
  }

  /** Ask the server for the account's Premium status now. */
  check(): Promise<void> {
    if (this.#inflight) return this.#inflight;
    const bridge = this.#bridge();
    if (!bridge || !this.snapshot) return Promise.resolve();
    this.checking = true;
    this.#lastAttempt = Date.now();
    this.#inflight = (async () => {
      try {
        const snapshot = await this.#track(bridge.check());
        this.snapshot = snapshot;
        if (snapshot.offline) {
          this.checkError = snapshot.premium ? "" : describeAccountError("account_network");
        } else {
          this.#verifiedAt = Date.now();
          this.checkError = "";
        }
      } catch (error) {
        if (accountErrorToken(error) === "account_signed_out") {
          this.#signedOut("Your sign-in ended. Please sign in again.");
        } else {
          this.checkError = describeAccountError(error);
        }
      } finally {
        this.checking = false;
        this.#inflight = null;
      }
    })();
    return this.#inflight;
  }

  #signedOut(notice = ""): void {
    this.snapshot = null;
    this.checkError = "";
    this.notice = notice;
    this.#verifiedAt = 0;
  }

  /** Mail a sign-in code. Rejects with a message for the user. */
  async requestCode(email: string): Promise<void> {
    const bridge = this.#requireBridge();
    try {
      await this.#track(bridge.requestCode(email));
    } catch (error) {
      throw new Error(describeAccountError(error));
    }
  }

  /** Sign in with the mailed code (and check Premium). Rejects with a message for the user. */
  async verifyCode(email: string, code: string): Promise<void> {
    const bridge = this.#requireBridge();
    try {
      const snapshot = await this.#track(bridge.verifyCode(email, code));
      this.snapshot = snapshot;
      this.notice = "";
      this.checkError = "";
      if (!snapshot.offline) this.#verifiedAt = Date.now();
    } catch (error) {
      throw new Error(describeAccountError(error));
    }
  }

  async signOut(): Promise<void> {
    const bridge = this.#bridge();
    this.#signedOut();
    if (bridge) await this.#track(bridge.signOut()).catch(() => {});
  }

  /** Plans and payment details (cached for a few minutes). Rejects with a message. */
  async plans(): Promise<PlanCatalog> {
    if (this.#plans && Date.now() - this.#plans.at < PLANS_TTL_MS) return this.#plans.catalog;
    const bridge = this.#requireBridge();
    try {
      const catalog = await this.#track(bridge.plans());
      this.#plans = { at: Date.now(), catalog };
      return catalog;
    } catch (error) {
      throw new Error(describeAccountError(error));
    }
  }

  async requestPayment(plan: BillingInterval): Promise<PaymentRequest> {
    const bridge = this.#requireBridge();
    try {
      return await this.#track(bridge.requestPayment(plan));
    } catch (error) {
      if (accountErrorToken(error) === "account_signed_out") this.#signedOut("Your sign-in ended. Please sign in again.");
      throw new Error(describeAccountError(error));
    }
  }

  async payments(): Promise<PaymentRequest[]> {
    const bridge = this.#requireBridge();
    try {
      return await this.#track(bridge.payments());
    } catch (error) {
      if (accountErrorToken(error) === "account_signed_out") this.#signedOut("Your sign-in ended. Please sign in again.");
      throw new Error(describeAccountError(error));
    }
  }

  async openPortal(): Promise<void> {
    const bridge = this.#requireBridge();
    try {
      await bridge.openPortal();
    } catch (error) {
      throw new Error(describeAccountError(error));
    }
  }

  #requireBridge(): AccountBridge {
    const bridge = this.#bridge();
    if (!bridge) throw new Error(describeAccountError("account_unavailable"));
    return bridge;
  }
}

export const account = new AccountStore();
