import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const framework = join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319");
const root = resolve(import.meta.dirname, "../../..");
const bin = join(root, "resources/bin/freefall");
const exe = join(bin, "cyrene-color.exe");
execFileSync(
  join(framework, "csc.exe"),
  [
    "/nologo",
    "/target:winexe",
    "/platform:x64",
    "/optimize+",
    "/codepage:65001",
    ...[
      "WindowsBase",
      "PresentationCore",
      "PresentationFramework",
      "UIAutomationClient",
      "UIAutomationTypes",
    ].map((name) => "/reference:" + join(framework, "WPF", name + ".dll")),
    "/reference:" + join(framework, "System.Xaml.dll"),
    "/out:" + exe,
    join(import.meta.dirname, "PaintPass.cs"),
  ],
  { stdio: "inherit", windowsHide: true },
);
await writeFile(
  join(bin, "Color-SHA256"),
  createHash("sha256")
    .update(await readFile(exe))
    .digest("hex"),
);
