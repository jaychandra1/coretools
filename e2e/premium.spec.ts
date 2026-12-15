import { expect, test, type Page } from "@playwright/test";
import { CODE, EMAIL, mockAccount } from "./account-mock";

// The Premium gate in the web build, against a mocked account server: the
// locked screen, email sign-in, paying, and unlocking with nothing to type.

async function openTab(page: Page, name: string) {
  await page.getByRole("button", { name, exact: true }).click();
}

test("a Premium tool is locked until the account server says Premium, then unlocks by itself", async ({
  page,
  context,
}) => {
  const server = await mockAccount(context);
  await page.goto("./");

  // Free tools are untouched.
  await openTab(page, "Diff-Checker");
  await expect(page.locator("main")).toContainText(/Original/);

  // Locked: badge, benefits, pricing, sign-in.
  await openTab(page, "Codec");
  const main = page.locator("main");
  await expect(main.locator(".badge")).toHaveText("★ Premium");
  await expect(main.getByRole("heading", { name: "Codec" })).toBeVisible();
  await expect(main.getByText(/SHA-256 \/ SHA-512/)).toBeVisible();
  await expect(main.getByLabel("Pricing")).toContainText("$29.00 once");
  await expect(main).not.toContainText(/never leaves your device/);

  // Sign in with the emailed code.
  await main.getByLabel("Email").fill(EMAIL);
  await main.getByRole("button", { name: "Email me a code" }).click();
  await main.getByLabel("Code").fill("000000");
  await main.getByRole("button", { name: "Sign in" }).click();
  await expect(main.getByRole("alert")).toContainText("isn't right");
  await main.getByLabel("Code").fill(CODE);
  await main.getByRole("button", { name: "Sign in" }).click();

  // Signed in, no Premium: plans and Upgrade.
  await expect(main.getByRole("heading", { name: "Upgrade to Premium" })).toBeVisible();
  await expect(main).toContainText(`Signed in as ${EMAIL}`);
  await main.getByRole("button", { name: "Upgrade" }).first().click();
  await expect(main.getByRole("heading", { name: /^Pay \$29\.00/ })).toBeVisible();
  await expect(main.locator(".reference")).toHaveText(/^CT-/);
  await expect(main).toContainText("owner@bank");
  expect(server.requests).toEqual(["lifetime"]);

  // The developer confirms the payment; the app picks it up.
  server.premium = true;
  server.status = "active";
  await main.getByRole("button", { name: "Check now" }).click();
  await expect(main).toContainText(/never leaves your device/, { timeout: 15_000 });

  // The header knows too.
  await expect(page.getByRole("button", { name: EMAIL })).toBeVisible();
});

test("a revoked account loses Premium at the next check", async ({ page, context }) => {
  const server = await mockAccount(context, { signedIn: true, premium: true });
  await page.goto("./");
  await openTab(page, "Codec");
  await expect(page.locator("main")).toContainText(/never leaves your device/, { timeout: 30_000 });

  server.premium = false;
  server.status = "revoked";
  await page.getByRole("button", { name: EMAIL }).click();
  await page.getByRole("button", { name: "Check Premium now" }).click();
  await page.getByRole("button", { name: "Close dialog" }).click();
  await expect(page.locator("main")).toContainText("Premium was turned off for this account");
});

test("signing out locks the Premium tools again", async ({ page, context }) => {
  await mockAccount(context, { signedIn: true, premium: true });
  await page.goto("./");
  await openTab(page, "Codec");
  await expect(page.locator("main")).toContainText(/never leaves your device/, { timeout: 30_000 });
  await page.getByRole("button", { name: EMAIL }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.locator("main")).toContainText("Sign in to unlock");
});

test("a locked vault tool still lets its owner export their data", async ({ page, context }) => {
  const server = await mockAccount(context, { signedIn: true, premium: true });
  await page.goto("./");

  // Make a vault with one account while Premium.
  await openTab(page, "Authenticator");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByPlaceholder(/New password/).fill("tram violet kettle ninety");
  await page.getByPlaceholder("Confirm new password").fill("tram violet kettle ninety");
  await page.getByRole("button", { name: "Set password & encrypt" }).click();
  await expect(page.getByText("Secrets are encrypted at rest.")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Close dialog" }).click();
  await page.getByRole("button", { name: "+ Add" }).click();
  await page.getByRole("button", { name: "Manual entry" }).click();
  await page.getByPlaceholder("GitHub").fill("Kept Issuer");
  await page.getByPlaceholder("JBSW Y3DP EHPK 3PXP").fill("JBSWY3DPEHPK3PXP");
  await page.getByRole("button", { name: "Add account" }).last().click();
  await expect(page.getByText("Kept Issuer")).toBeVisible();

  // Premium ends.
  server.premium = false;
  server.status = "expired";
  await page.getByRole("button", { name: EMAIL }).click();
  await page.getByRole("button", { name: "Check Premium now" }).click();
  await page.getByRole("button", { name: "Close dialog" }).click();
  const main = page.locator("main");
  await expect(main).toContainText("Your Premium ended");
  await expect(main).not.toContainText("Kept Issuer");

  // …but the data can still leave.
  await main.getByRole("button", { name: "Export my data" }).click();
  await expect(main.getByRole("heading", { name: "Export your 2FA accounts" })).toBeVisible();
  await expect(main).toContainText("This device holds 1 2FA account");
  await expect(main.getByRole("button", { name: "Export encrypted backup file…" })).toBeEnabled();
  await expect(main.getByRole("button", { name: "Export for another authenticator…" })).toBeEnabled();
  // No way into the tool itself from here.
  await expect(main.getByRole("button", { name: "+ Add" })).toHaveCount(0);
});
