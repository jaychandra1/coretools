import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

// The Store marker is read once, when the module loads — as in the app,
// where Rust sets it before any page script runs.
async function loadWith(win: object) {
  vi.stubGlobal("window", win);
  vi.resetModules();
  return (await import("./tauri")).tauriPlatform;
}

describe("tauriPlatform updates", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("offers update checks in a copy installed from the website", async () => {
    const platform = await loadWith({});
    expect(platform.storeInstall).toBe(false);
    expect(platform.updates).toBeDefined();
  });

  it("leaves updates to the Microsoft Store in a Store install", async () => {
    const platform = await loadWith({ __CORETOOLS_STORE__: true });
    expect(platform.storeInstall).toBe(true);
    expect(platform.updates).toBeUndefined();
  });

  it("ignores a marker that isn't exactly true", async () => {
    const platform = await loadWith({ __CORETOOLS_STORE__: "yes" });
    expect(platform.storeInstall).toBe(false);
    expect(platform.updates).toBeDefined();
  });
});

// The account bridge only names fixed Rust commands (src-tauri/src/account.rs);
// URLs, tokens and the pass never cross IPC.
describe("tauriPlatform account", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    invoke.mockReset();
  });

  it("maps every call to its account command", async () => {
    const account = (await loadWith({})).account!;
    invoke.mockResolvedValue(null);

    await account.status();
    await account.requestCode("me@example.com");
    await account.verifyCode("me@example.com", "123456");
    await account.check();
    await account.signOut();
    await account.plans();
    await account.requestPayment("year");
    await account.payments();
    await account.openPortal();

    expect(invoke.mock.calls).toEqual([
      ["account_status"],
      ["account_request_code", { email: "me@example.com" }],
      ["account_verify_code", { email: "me@example.com", code: "123456" }],
      ["account_check"],
      ["account_sign_out"],
      ["account_plans"],
      ["account_request_payment", { plan: "year" }],
      ["account_payments"],
      ["account_open_portal"],
    ]);
  });

  it("passes Rust's error tokens through unchanged", async () => {
    const account = (await loadWith({})).account!;
    invoke.mockRejectedValue("account_invalid_code");
    await expect(account.verifyCode("me@example.com", "000000")).rejects.toBe("account_invalid_code");
  });

  it("reports no accounts when the backend can't answer", async () => {
    const account = (await loadWith({})).account!;
    invoke.mockResolvedValueOnce(true);
    await expect(account.available()).resolves.toBe(true);
    invoke.mockRejectedValueOnce(new Error("no such command"));
    await expect(account.available()).resolves.toBe(false);
  });
});
