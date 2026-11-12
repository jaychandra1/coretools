/**
 * What's on sale. Prices come from PLAN_PRICES; a plan without a price isn't
 * offered. Team and enterprise plans are by enquiry (SALES_CONTACT) until
 * seat management exists.
 */

import type { Config } from "./config.js";
import type { Ctx } from "./context.js";
import { json } from "./http.js";
import type { BillingInterval, Plan, PlanCatalog } from "./types.js";

const NAMES: Record<BillingInterval, string> = {
  lifetime: "Premium — Lifetime",
  year: "Premium — Yearly",
  month: "Premium — Monthly",
};

const SUFFIX: Record<BillingInterval, string> = {
  lifetime: " once",
  year: " / year",
  month: " / month",
};

const ORDER: BillingInterval[] = ["lifetime", "year", "month"];

export function formatPrice(amount: string, currency: string): string {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).format(Number(amount));
  } catch {
    return `${amount} ${currency}`;
  }
}

export function plansOf(config: Config): Plan[] {
  return ORDER.filter((interval) => config.prices.has(interval)).map((interval) => {
    const price = config.prices.get(interval)!;
    return {
      id: interval,
      name: NAMES[interval],
      interval,
      price,
      priceLabel: formatPrice(price, config.currency) + SUFFIX[interval],
    };
  });
}

export function catalogOf(config: Config): PlanCatalog {
  return {
    currency: config.currency,
    plans: plansOf(config),
    paymentMethods: config.paymentMethods,
    note: config.paymentNote,
    contact: config.salesContact,
  };
}

/** GET /api/plans — public. */
export async function plans(ctx: Ctx): Promise<Response> {
  return json(200, catalogOf(ctx.config), { "Cache-Control": "public, max-age=300" });
}
