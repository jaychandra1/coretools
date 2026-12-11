/**
 * Premium accounts: the shapes shared by the account bridge (desktop: Rust,
 * browser: fetch), the account store and the UI. The server's side of the
 * contract is server/API.md; keep the two in step.
 *
 * There are no license keys. A person signs in with their email (a one-time
 * code is mailed to them), and the account server decides whether that email
 * has Premium. The app never decides it on its own: the only local evidence
 * it accepts is a pass the server signed (Ed25519), which lets a Premium
 * account keep working offline until the pass expires.
 */

/** What a plan is. Team and enterprise are reserved for later. */
export type PlanType = "free" | "premium" | "team" | "enterprise";

/** How long one payment buys. */
export type BillingInterval = "lifetime" | "year" | "month";

/**
 * The account's Premium state on the server. "expired" is a time-limited
 * plan (monthly, yearly) whose paid period ended.
 */
export type PremiumStatus = "none" | "active" | "revoked" | "expired";

/** The signed-in account and what it's entitled to, as this device knows it. */
export interface AccountSnapshot {
  email: string;
  premium: boolean;
  plan: PlanType;
  status: PremiumStatus;
  interval: BillingInterval | null;
  /** When a time-limited plan ends (ISO 8601); null = lifetime or not Premium. */
  expiresAt: string | null;
  /**
   * Until when this device may treat Premium as active without reaching the
   * server again: the signed pass's expiry (ISO 8601). null = no valid pass
   * here, so Premium needs a successful check first.
   */
  validUntil: string | null;
  /** The last successful check with the server (ISO 8601), or null. */
  checkedAt: string | null;
  /** This answer came from the stored pass because the server was unreachable. */
  offline: boolean;
}

/** One plan on sale, as GET /api/plans lists it. */
export interface Plan {
  /** "lifetime" | "year" | "month" — also what a payment request names. */
  id: BillingInterval;
  name: string;
  interval: BillingInterval;
  /** Decimal string in `currency`, e.g. "29.00". */
  price: string;
  /** Ready to show: "$29 once", "$12 / year". */
  priceLabel: string;
}

/** A way to pay the owner directly (no payment provider). */
export interface PaymentMethod {
  label: string;
  /** What to pay to: an account number, UPI ID, PayPal.me name… */
  details: string;
  /** An https page that takes the payment, when there is one. */
  url?: string;
}

export interface PlanCatalog {
  currency: string;
  plans: Plan[];
  paymentMethods: PaymentMethod[];
  /** The owner's note shown with the payment details, or "". */
  note: string;
  /** Where team and enterprise enquiries go (mailto: or https), or "". */
  contact: string;
}

export type PaymentStatus = "pending" | "paid" | "rejected" | "canceled" | "refunded";

/**
 * A payment the buyer said they'd make. The reference goes in the payment's
 * note so the owner can match the money to the account; confirming it in the
 * admin portal turns Premium on.
 */
export interface PaymentRequest {
  reference: string;
  plan: BillingInterval;
  amount: string;
  currency: string;
  status: PaymentStatus;
  createdAt: string;
  confirmedAt: string | null;
  paymentMethods: PaymentMethod[];
  note: string;
}

/**
 * Stable error tokens every bridge rejects with (as Error.message on the
 * browser, as the rejected string on desktop). describeAccountError() turns
 * them into words.
 */
export type AccountError =
  | "account_unavailable" // this build has no account server
  | "account_network" // the server couldn't be reached
  | "account_invalid_email"
  | "account_rate_limited" // too many codes asked for; try later
  | "account_invalid_code"
  | "account_code_expired"
  | "account_too_many_attempts" // that code is used up; ask for a new one
  | "account_signed_out" // the session ended (expired, revoked): sign in again
  | "account_plan_unavailable"
  | "account_server" // the server failed
  | "account_keychain" // desktop: the OS keychain refused to keep the session
  | "account_bad_response"; // the answer didn't make sense (or its pass didn't verify)

/**
 * Talks to the account server. Desktop: Rust owns the network, the session
 * token (OS keychain) and the pass, and only goes to fixed endpoints. Browser:
 * fetch to the configured server with the token in localStorage.
 */
export interface AccountBridge {
  /** Whether this build knows an account server. Never touches the network. */
  available(): Promise<boolean>;
  /** The signed-in account from this device's records only (no network); null = signed out. */
  status(): Promise<AccountSnapshot | null>;
  /** Mail a one-time sign-in code to `email`. */
  requestCode(email: string): Promise<void>;
  /** Exchange the code for a session; then check Premium. */
  verifyCode(email: string, code: string): Promise<AccountSnapshot>;
  /**
   * Ask the server for the account's Premium status (GET
   * /api/user/premium-status). Offline, it answers from the stored pass with
   * `offline: true`. Rejects "account_signed_out" when the session ended.
   */
  check(): Promise<AccountSnapshot>;
  /** End the session on the server (best effort) and forget it here. */
  signOut(): Promise<void>;
  /** Plans, prices and how to pay. Needs no sign-in. */
  plans(): Promise<PlanCatalog>;
  /** Start paying for `plan`: returns the reference and payment details. */
  requestPayment(plan: BillingInterval): Promise<PaymentRequest>;
  /** The account's payment history, newest first. */
  payments(): Promise<PaymentRequest[]>;
  /** Open the account page on the server's site in the user's browser. */
  openPortal(): Promise<void>;
}
