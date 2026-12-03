import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { captureShellProcessIdentity, terminateVerifiedShellTree } from "./shell-process-identity";

describe("Windows owned process identity, without sandbox or ACL changes", () => {
  it.runIf(process.platform === "win32")("refuses a mismatched creation identity and terminates only the matching disposable process", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { windowsHide: true, stdio: "ignore" });
    const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
    try {
      await new Promise<void>((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
      const identity = await captureShellProcessIdentity(child.pid!);
      expect(identity).toMatch(/^\d+$/u);
      await expect(terminateVerifiedShellTree(child.pid!, String(BigInt(identity!) + 1n))).rejects.toMatchObject({ code: "PROCESS_TREE_IDENTITY_UNVERIFIED" });
      expect(child.exitCode).toBeNull(); expect(() => process.kill(child.pid!, 0)).not.toThrow();
      await terminateVerifiedShellTree(child.pid!, identity);
      await closed;
      expect(child.exitCode).not.toBeNull();
    } finally { if (child.exitCode === null) child.kill(); await closed; }
  }, 30_000);
  it("refuses missing creation identities without launching a terminator", async () => {
    await expect(terminateVerifiedShellTree(123, null)).rejects.toMatchObject({ code: "PROCESS_TREE_IDENTITY_UNVERIFIED" });
    expect(await captureShellProcessIdentity(0)).toBeNull();
  });
});
