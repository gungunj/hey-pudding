import { beforeEach, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const { syncVault, useVault } = await import("../../src/knowledge/VaultPanel");
const vault = { name: "Sketches", count: 2, skipped: 0, token: "v1" };
beforeEach(() => {
  invoke.mockReset();
  useVault.setState(useVault.getInitialState(), true);
});
it("loads metadata only and treats a cancelled native picker as a no-op", async () => {
  invoke.mockResolvedValueOnce(null).mockResolvedValueOnce(false);
  await syncVault();
  await syncVault("mount_vault");
  expect(invoke.mock.calls).toEqual([["vault_status"], ["mount_vault", {}]]);
  expect(useVault.getState()).toMatchObject({
    vault: null,
    busy: false,
    revision: 0,
  });
});
it("refreshes using only the granted token, rejects duplicate clicks and disconnects using the new token", async () => {
  invoke
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(vault)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...vault, token: "v2" })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(null);
  await syncVault("mount_vault");
  await Promise.all([syncVault("refresh_vault"), syncVault("refresh_vault")]);
  await syncVault("detach_vault");
  expect(invoke.mock.calls.filter(([cmd]) => cmd !== "vault_status")).toEqual([
    ["mount_vault", {}],
    ["refresh_vault", { token: "v1" }],
    ["detach_vault", { token: "v2" }],
  ]);
  expect(useVault.getState()).toMatchObject({
    vault: null,
    revision: 3,
    notice: "vaultDetached",
  });
});
it("keeps the previous snapshot after a failed refresh and can retry", async () => {
  useVault.setState({ vault });
  invoke
    .mockRejectedValueOnce("vaultChanged")
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...vault, count: 3 });
  await syncVault("refresh_vault");
  expect(useVault.getState()).toMatchObject({
    vault,
    busy: false,
    revision: 0,
    error: "vaultChanged",
  });
  await syncVault("refresh_vault");
  expect(useVault.getState()).toMatchObject({
    vault: { count: 3 },
    busy: false,
    revision: 1,
    error: undefined,
  });
});
