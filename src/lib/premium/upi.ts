/**
 * UPI payments: the `upi://pay` link every Indian UPI app (Paytm, PhonePe,
 * Google Pay, BHIM, bank apps) reads from a QR code. Scanning it fills in
 * the payee, the amount and the note — so the buyer can't miss the UPI ID
 * or forget the payment reference.
 *
 * Only the NPCI "P2P" fields are used (pa, pn, am, cu, tn): merchant fields
 * (mc, tr, sign) on a personal UPI ID make some apps refuse the payment.
 */

import QRCode from "qrcode";
import type { PaymentMethod, PaymentRequest } from "./types";

/** A UPI ID (virtual payment address): `name@handle`. */
const VPA = /^[A-Za-z0-9.\-_]{2,256}@[A-Za-z][A-Za-z0-9]{1,64}$/;

/** The payee name UPI apps show while confirming. */
export const UPI_PAYEE_NAME = "CoreTools";

export function isUpiId(value: string): boolean {
  return VPA.test(value.trim());
}

/** The payment method that is a UPI ID, if any. */
export function findUpiMethod(methods: readonly PaymentMethod[]): PaymentMethod | null {
  return (
    methods.find((m) => /\bupi\b/i.test(m.label) && isUpiId(m.details)) ??
    methods.find((m) => isUpiId(m.details)) ??
    null
  );
}

/**
 * The `upi://pay` link for a payment request, or null when it can't be paid
 * by UPI (not in rupees, or no UPI ID among the payment methods).
 */
export function upiLink(payment: PaymentRequest): string | null {
  if (payment.currency.toUpperCase() !== "INR") return null;
  const method = findUpiMethod(payment.paymentMethods);
  const amount = Number(payment.amount);
  if (!method || !Number.isFinite(amount) || amount <= 0) return null;
  const params = new URLSearchParams({
    pa: method.details.trim(),
    pn: UPI_PAYEE_NAME,
    am: amount.toFixed(2),
    cu: "INR",
    tn: payment.reference,
  });
  // UPI apps expect %20, not "+", for spaces, and the UPI ID's "@" as it
  // is (as in bank-issued QR codes).
  return `upi://pay?${params.toString().replace(/\+/g, "%20").replace(/%40/g, "@")}`;
}

/** The link as a QR code (SVG data: URL), sharp at any size. */
export async function upiQrDataUrl(link: string): Promise<string> {
  const svg = await QRCode.toString(link, {
    type: "svg",
    margin: 2,
    errorCorrectionLevel: "M",
    color: { dark: "#000000", light: "#ffffff" },
  });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
