import { describe, expect, it } from "vitest";
import { findUpiMethod, isUpiId, upiLink, upiQrDataUrl } from "./upi";
import type { PaymentRequest } from "./types";

function payment(overrides: Partial<PaymentRequest> = {}): PaymentRequest {
  return {
    reference: "CT-2R3Q-P98S",
    plan: "year",
    amount: "129.00",
    currency: "INR",
    status: "pending",
    createdAt: "2026-12-15T10:00:00Z",
    confirmedAt: null,
    paymentMethods: [{ label: "UPI", details: "jdg.initiates@ptaxis" }],
    note: "",
    ...overrides,
  };
}

describe("UPI", () => {
  it("recognises UPI IDs", () => {
    expect(isUpiId("jdg.initiates@ptaxis")).toBe(true);
    expect(isUpiId("9876543210@paytm")).toBe(true);
    expect(isUpiId("paypal.me/you")).toBe(false);
    expect(isUpiId("you@gmail.com")).toBe(false);
    expect(isUpiId("@okaxis")).toBe(false);
  });

  it("finds the UPI method, preferring one labelled UPI", () => {
    expect(
      findUpiMethod([
        { label: "PayPal", details: "paypal.me/you" },
        { label: "UPI", details: "me@okaxis" },
      ])?.details,
    ).toBe("me@okaxis");
    expect(findUpiMethod([{ label: "Bank", details: "IFSC 0001" }])).toBeNull();
  });

  it("builds a upi://pay link with payee, amount and the reference as the note", () => {
    const link = upiLink(payment());
    expect(link).toBe("upi://pay?pa=jdg.initiates@ptaxis&pn=CoreTools&am=129.00&cu=INR&tn=CT-2R3Q-P98S");
    const params = new URL(link!.replace("upi://", "https://x/")).searchParams;
    expect(params.get("pa")).toBe("jdg.initiates@ptaxis");
    expect(params.get("tn")).toBe("CT-2R3Q-P98S");
  });

  it("has no link outside rupees or without a UPI ID", () => {
    expect(upiLink(payment({ currency: "USD" }))).toBeNull();
    expect(upiLink(payment({ paymentMethods: [{ label: "PayPal", details: "paypal.me/you" }] }))).toBeNull();
  });

  it("renders the link as an SVG QR code", async () => {
    const url = await upiQrDataUrl("upi://pay?pa=a@b&am=1.00&cu=INR");
    expect(url.startsWith("data:image/svg+xml")).toBe(true);
    expect(decodeURIComponent(url)).toContain("<svg");
  });
});
