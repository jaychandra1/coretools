import { expect, test, type Page } from "@playwright/test";
import { mockAccount } from "./account-mock";

// A throwaway test password; each test runs in a fresh browser profile.
const PASSWORD = "tram violet kettle ninety";

async function openTab(page: Page, name: string) {
  await page.getByRole("button", { name, exact: true }).click();
}

async function createVault(page: Page) {
  await openTab(page, "Authenticator");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByPlaceholder(/New password/).fill(PASSWORD);
  await page.getByPlaceholder("Confirm new password").fill(PASSWORD);
  await page.getByRole("button", { name: "Set password & encrypt" }).click();
  await expect(page.getByText("Secrets are encrypted at rest.")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Close dialog" }).click();
}

// The tools behind Premium (Authenticator, Credential-Manager, Codec) are
// tested as a signed-in Premium account; e2e/premium.spec.ts covers the gate.
test.beforeEach(async ({ page, context }) => {
  await mockAccount(context, { signedIn: true, premium: true });
  await page.goto("./");
});

test("every tool opens, including the lazily loaded ones", async ({ page }) => {
  for (const [tab, marker] of [
    ["YML-Validator", /Kubernetes manifest/],
    ["Grammar-Polisher", /./],
    ["JSON-Studio", /local only/],
    ["Codec", /never leaves your device/],
    ["Diff-Checker", /Original/],
  ] as const) {
    await openTab(page, tab);
    await expect(page.locator("main")).toContainText(marker, { timeout: 30_000 });
  }
});

test("the master password policy blocks weak passwords", async ({ page }) => {
  await openTab(page, "Authenticator");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByPlaceholder(/New password/).fill("password1234");
  await page.getByPlaceholder("Confirm new password").fill("password1234");
  await expect(page.getByText(/one of the first words attackers try/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Set password & encrypt" })).toBeDisabled();
});

test("vault: encrypt, add an account, lock, unlock", async ({ page }) => {
  await createVault(page);

  await page.getByRole("button", { name: "+ Add" }).click();
  await page.getByRole("button", { name: "Manual entry" }).click();
  await page.getByPlaceholder("GitHub").fill("E2E Issuer");
  await page.getByPlaceholder("user@example.com").fill("e2e@example.com");
  await page.getByPlaceholder("JBSW Y3DP EHPK 3PXP").fill("JBSWY3DPEHPK3PXP");
  await page.getByRole("button", { name: "Add account" }).last().click();
  await expect(page.getByText("E2E Issuer")).toBeVisible();
  await expect(page.getByRole("button", { name: /Copy code \d{6}/ })).toBeVisible();

  // Names are sealed on disk (F-14): nothing identifying in IndexedDB.
  const stored = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const open = indexedDB.open("coretools-authenticator");
        open.onsuccess = () => {
          const read = open.result.transaction("entries").objectStore("entries").getAll();
          read.onsuccess = () => resolve(JSON.stringify(read.result));
        };
      }),
  );
  expect(stored).not.toContain("E2E Issuer");
  expect(stored).not.toContain("e2e@example.com");

  await page.getByRole("button", { name: /Lock/ }).first().click();
  await expect(page.getByText("Authenticator locked")).toBeVisible();
  await expect(page.getByText("E2E Issuer")).toHaveCount(0);

  await page.getByPlaceholder("Encryption password").fill("wrong password value");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByText("Wrong password")).toBeVisible({ timeout: 20_000 });

  await page.getByPlaceholder("Encryption password").fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByText("E2E Issuer")).toBeVisible({ timeout: 20_000 });
});

test("credential manager: add, search, sealed at rest, audited", async ({ page }) => {
  await createVault(page);
  await openTab(page, "Credential-Manager");
  await page.getByRole("button", { name: "+ Add credential" }).click();
  await page.getByPlaceholder("AWS Production").fill("E2E Console");
  await page.getByPlaceholder("devops-admin").fill("e2e-user");
  await page.getByRole("button", { name: "Generate" }).click();
  await page.getByRole("button", { name: "Add credential" }).last().click();
  await expect(page.getByText("E2E Console")).toBeVisible();

  await page.getByPlaceholder(/Search platform/).fill("nothing-matches-this");
  await expect(page.getByText("E2E Console")).toHaveCount(0);
  await page.getByPlaceholder(/Search platform/).fill("e2e");
  await expect(page.getByText("E2E Console")).toBeVisible();

  await page.getByRole("button", { name: "Activity log" }).click();
  await expect(page.getByText(/Integrity verified/)).toBeVisible();
});

test("credential manager: spaces split the list; All keeps every login", async ({ page }) => {
  await createVault(page);
  await openTab(page, "Credential-Manager");
  await page.getByRole("button", { name: "+ Add credential" }).click();
  await page.getByPlaceholder("AWS Production").fill("E2E Bank");
  await page.getByRole("button", { name: "Add credential" }).last().click();
  await expect(page.getByText("E2E Bank")).toBeVisible();

  // A new space opens empty; adding from it files the login there.
  await page.getByRole("button", { name: "+ New space" }).click();
  await page.getByLabel("Space name").fill("Dev team");
  await page.getByRole("button", { name: "Create space" }).click();
  await expect(page.getByRole("tab", { name: "Dev team, 0 logins" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "+ Add credential" }).first().click();
  await page.getByPlaceholder("AWS Production").fill("E2E GitHub");
  await page.getByRole("button", { name: "Add credential" }).last().click();
  await expect(page.getByText("E2E GitHub")).toBeVisible();
  await expect(page.getByText("E2E Bank")).toHaveCount(0);

  await page.getByRole("tab", { name: "All, 2 logins" }).click();
  await expect(page.getByText("E2E Bank")).toBeVisible();
  await expect(page.getByText("E2E GitHub")).toBeVisible();
});

test("credential manager: All can be hidden once every login is in a space", async ({ page }) => {
  await createVault(page);
  await openTab(page, "Credential-Manager");
  await page.getByRole("button", { name: "+ Add credential" }).click();
  await page.getByPlaceholder("AWS Production").fill("E2E Work login");
  await page.getByLabel("Space", { exact: true }).selectOption({ label: "New space…" });
  await page.getByLabel("Space", { exact: true }).fill("Work");
  await page.getByRole("button", { name: "Add credential" }).last().click();

  const showAll = page.getByRole("switch", { name: "Show All" });
  await expect(showAll).toBeChecked();
  await showAll.uncheck();
  await expect(page.getByRole("tab", { name: /^All,/ })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Work, 1 login" })).toHaveAttribute("aria-selected", "true");

  // A login without a space brings All back, so it can't become unreachable.
  await page.getByRole("button", { name: "+ Add credential" }).click();
  await page.getByPlaceholder("AWS Production").fill("E2E Loose login");
  await page.getByLabel("Space", { exact: true }).selectOption({ label: "No space (All only)" });
  await page.getByRole("button", { name: "Add credential" }).last().click();
  await expect(page.getByRole("tab", { name: "All, 2 logins" })).toBeVisible();
  await expect(showAll).toHaveCount(0);
});

test("credential manager: spaces can be reordered by arrows and by dragging", async ({ page }) => {
  await createVault(page);
  await openTab(page, "Credential-Manager");
  for (const [platform, space] of [
    ["E2E A", "Alpha"],
    ["E2E B", "Beta"],
  ]) {
    await page.getByRole("button", { name: "+ Add credential" }).click();
    await page.getByPlaceholder("AWS Production").fill(platform);
    await page.getByLabel("Space", { exact: true }).selectOption({ label: "New space…" });
    await page.getByLabel("Space", { exact: true }).fill(space);
    await page.getByRole("button", { name: "Add credential" }).last().click();
    await expect(page.getByText(platform)).toBeVisible();
  }
  const order = () =>
    page.getByRole("tab").evaluateAll((tabs) => tabs.map((t) => t.getAttribute("aria-label")?.split(",")[0]));
  expect(await order()).toEqual(["All", "Alpha", "Beta"]);

  await page.getByRole("button", { name: "Manage spaces" }).click();
  await page.getByRole("button", { name: "Move Beta up" }).click();
  await expect.poll(order).toEqual(["All", "Beta", "Alpha"]);
  await page.keyboard.press("Escape");

  await page.getByRole("tab", { name: /^Alpha,/ }).dragTo(page.getByRole("tab", { name: /^Beta,/ }));
  await expect.poll(order).toEqual(["All", "Alpha", "Beta"]);
});

test("credential manager: logins can be put in your own order", async ({ page }) => {
  await createVault(page);
  await openTab(page, "Credential-Manager");
  for (const name of ["E2E Alpha", "E2E Bravo", "E2E Charlie"]) {
    await page.getByRole("button", { name: "+ Add credential" }).click();
    await page.getByPlaceholder("AWS Production").fill(name);
    await page.getByRole("button", { name: "Add credential" }).last().click();
    await expect(page.getByText(name)).toBeVisible();
  }
  const order = () => page.locator(".platform-name").allTextContents();
  expect(await order()).toEqual(["E2E Alpha", "E2E Bravo", "E2E Charlie"]); // A–Z until reordered

  await page.getByRole("button", { name: "Reorder" }).click();
  await page.getByRole("button", { name: "Move E2E Charlie up" }).click();
  await expect.poll(order).toEqual(["E2E Alpha", "E2E Charlie", "E2E Bravo"]);

  const row = (name: string) => page.getByRole("row").filter({ hasText: name });
  await row("E2E Alpha").dragTo(row("E2E Bravo"));
  await expect.poll(order).toEqual(["E2E Charlie", "E2E Bravo", "E2E Alpha"]);

  await page.getByRole("button", { name: "Sort A–Z" }).click();
  await expect.poll(order).toEqual(["E2E Alpha", "E2E Bravo", "E2E Charlie"]);
});

test("JSON-Studio doesn't keep a recovery copy of credentials", async ({ page }) => {
  await openTab(page, "JSON-Studio");
  await expect(page.locator("main")).toContainText(/local only/, { timeout: 30_000 });
  await page.locator(".monaco-editor .view-lines").first().click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Delete");
  await page.keyboard.type('{"aws":"AKIAIOSFODNN7EXAMPLE"}');
  await expect(page.getByText(/not saved: contains an AWS access key/)).toBeVisible({ timeout: 10_000 });
});

async function addAccount(page: Page, issuer: string) {
  await page.getByRole("button", { name: "+ Add" }).click();
  await page.getByRole("button", { name: "Manual entry" }).click();
  await page.getByPlaceholder("GitHub").fill(issuer);
  await page.getByPlaceholder("user@example.com").fill("e2e@example.com");
  await page.getByPlaceholder("JBSW Y3DP EHPK 3PXP").fill("JBSWY3DPEHPK3PXP");
  await page.getByRole("button", { name: "Add account" }).last().click();
  await expect(page.getByText(issuer)).toBeVisible();
}

test("vault: a deleted account can be undone", async ({ page }) => {
  await createVault(page);
  await addAccount(page, "Undo Me");
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Delete account" }).click();
  await expect(page.getByText("Undo Me")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Undo Me")).toBeVisible();
});

test("vault: exporting asks to confirm it's you", async ({ page }) => {
  await createVault(page);
  await addAccount(page, "Export Me");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await expect(page.getByText("Enter your master password to export your accounts.")).toBeVisible();
  await page.getByPlaceholder("Master password").fill(PASSWORD);
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("dialog", { name: "Export backup" })).toBeVisible({ timeout: 20_000 });
});

test("vault: a change in another tab shows up here instead of being overwritten", async ({ page, context }) => {
  await createVault(page);
  await addAccount(page, "First Tab");

  const other = await context.newPage();
  await other.goto("./");
  await openTab(other, "Authenticator");
  await other.getByPlaceholder("Encryption password").fill(PASSWORD);
  await other.getByRole("button", { name: "Unlock" }).click();
  await expect(other.getByText("First Tab")).toBeVisible({ timeout: 20_000 });
  await addAccount(other, "Second Tab");

  // Same key: the first tab reads the vault again and stays unlocked.
  await expect(page.getByText("Second Tab")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("First Tab")).toBeVisible();
  await expect(page.getByText("Authenticator locked")).toHaveCount(0);

  // And a change made here afterwards reaches the other tab, nothing lost.
  await addAccount(page, "Third Tab");
  await expect(other.getByText("Third Tab")).toBeVisible({ timeout: 10_000 });
  await expect(other.getByText("Second Tab")).toBeVisible();
});

test("Grammar-Polisher: checks text on the device and applies a fix", async ({ page }) => {
  await openTab(page, "Grammar-Polisher");
  const editor = page.getByRole("textbox", { name: "Your text" });
  await editor.fill("The the report is due tommorow.");
  // The engine (WebAssembly, in the app's own worker) loads on first use.
  const tomorrow = page.getByRole("button", { name: "tomorrow", exact: true });
  await expect(tomorrow).toBeVisible({ timeout: 30_000 });
  await tomorrow.click();
  await expect(editor).toHaveValue("The the report is due tomorrow.");
  await page.getByRole("button", { name: "The", exact: true }).click();
  await expect(editor).toHaveValue("The report is due tomorrow.");
});

test("Grammar-Polisher: rewrites in another tone, links untouched", async ({ page }) => {
  await openTab(page, "Grammar-Polisher");
  const editor = page.getByRole("textbox", { name: "Your text" });
  await editor.fill("Basically, we need to meet in order to decide. See https://example.com/basically");
  await page.getByRole("radio", { name: "Concise" }).click();
  await page.getByRole("button", { name: "Use this version" }).click();
  await expect(editor).toHaveValue("We need to meet to decide. See https://example.com/basically");
});

test("Codec: encodes as you type, swaps back, and encrypts round-trip", async ({ page }) => {
  await openTab(page, "Codec");
  const input = page.getByRole("textbox", { name: "Input text" });
  const output = page.getByRole("textbox", { name: "Output text" });
  await input.fill("Hello, Codec! 👋");
  await expect(output).toHaveValue("SGVsbG8sIENvZGVjISDwn5GL");
  await page.getByRole("button", { name: /Swap/ }).click();
  await expect(page.getByRole("heading", { name: "Base64 Decoder" })).toBeVisible();
  await expect(output).toHaveValue("Hello, Codec! 👋");

  await page.getByRole("tab", { name: "Encrypt" }).click();
  await input.fill("meet at nine");
  await page.getByPlaceholder("A long, unique passphrase").fill("correct horse battery staple");
  await page.getByRole("button", { name: "Encrypt", exact: true }).click();
  await expect(output).toHaveValue(/^aes-256-gcm\.pbkdf2-sha256\.600000\./);
  await expect(page.getByText("Encryption parameters")).toBeVisible();
  await page.getByRole("button", { name: /Swap/ }).click();
  await expect(output).toHaveValue("meet at nine");
});
