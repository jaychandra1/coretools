/**
 * Wire types. They mirror src/lib/premium/types.ts in the app (the server
 * package builds on its own, so it keeps its own copy); server/API.md is the
 * contract both follow.
 */

export type PlanType = "free" | "premium" | "team" | "enterprise";
export type BillingInterval = "lifetime" | "year" | "month";
export type PremiumStatus = "none" | "active" | "revoked" | "expired";
export type PaymentStatus = "pending" | "paid" | "rejected" | "canceled" | "refunded";
export type SessionClient = "desktop" | "web" | "portal";

export interface PaymentMethod {
  label: string;
  details: string;
  url?: string;
}

export interface Plan {
  id: BillingInterval;
  name: string;
  interval: BillingInterval;
  price: string;
  priceLabel: string;
}

export interface PlanCatalog {
  currency: string;
  plans: Plan[];
  paymentMethods: PaymentMethod[];
  note: string;
  contact: string;
}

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

/** A users row as the queries return it. */
export interface UserRow {
  id: string;
  name: string | null;
  email: string;
  premium_status: "none" | "active" | "revoked";
  plan_type: PlanType;
  billing_interval: BillingInterval | null;
  purchase_date: Date | string | null;
  premium_expires_at: Date | string | null;
  payment_reference: string | null;
  created_at: Date | string;
}

/** A payments row; amount comes back as text (see the queries). */
export interface PaymentRow {
  id: string;
  user_id: string | null;
  email: string;
  amount: string;
  currency: string;
  provider: string;
  payment_reference: string;
  provider_reference: string | null;
  payment_status: PaymentStatus;
  plan_type: string;
  billing_interval: BillingInterval;
  note: string | null;
  confirmed_by: string | null;
  confirmed_at: Date | string | null;
  created_at: Date | string;
}
