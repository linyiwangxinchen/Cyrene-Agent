import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { describe, it, beforeAll, afterAll, expect } from "vitest";

// Execute the very same Rust code as the Windows helper. No synthetic
// system-wide input, real clipboard access or global hook in unit tests.
describe.skipIf(spawnSync("rustc", ["--version"], { windowsHide: true }).status !== 0)("原生输入保护", () => {
  let temp: string;
  let exe: string;
  beforeAll(() => {
    temp = mkdtempSync(join(tmpdir(), "cyrene-input-"));
    exe = join(temp, process.platform === "win32" ? "guard.exe" : "guard");
    execFileSync(
      "rustc",
      ["--edition=2024", "--test", resolve("scripts/build/freefall/input_guard.rs"), "-o", exe],
      { cwd: temp, windowsHide: true },
    );
  }, 30000);
  afterAll(() => {
    if (temp) rmSync(temp, { recursive: true, force: true });
  });
  it.each([
    ["physical_motion", "真实鼠标超过阈值即接管，忽略自身移动和审批期间的移动"],
    ["chinese_clipboard", "中文剪贴板按序号还原，不覆盖用户新复制的内容"],
  ])("%s · %s", (name) => {
    const output = execFileSync(exe, ["--exact", "tests::" + name], { encoding: "utf8", windowsHide: true });
    expect(output).toContain("1 passed");
  });
});
