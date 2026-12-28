# Third-party notices

## Windows 桌面操控

Windows x64 版使用 [OpenSky 0.9.19](https://github.com/saadkamal/opensky/tree/5d243b03eb13c60502d82429456b4be5155cf2e1) 的动作校验、控件映射、坐标换算、重复判断和风险识别代码。Copyright (c) 2026 Saad Kamal and Opensky contributors。MIT 许可全文见 [vendor/opensky/LICENSE](vendor/opensky/LICENSE)。适配范围见 [接入说明](vendor/opensky/README.md)。

Windows x64 版包含 [Freefall 0.3.1](https://github.com/walidboulanouar/freefall/tree/9c899c04a16f013cac4e5ec325580dcf4c4253e4) 的 Windows 后端、客户端核心与安全规则。Copyright (c) 2026 Freefall contributors。随附 MIT 许可全文见 `resources/bin/freefall/LICENSE.txt`。昔涟使用自有进程入口和模型请求，关闭了主动切换焦点的操作。

独立画图使用 [Independent ReactOS Paint](https://github.com/katahiromz/RPaint/tree/825ab84c3f23400c084f310e8b492b654ab064f6) 的独立可执行程序，保留 Benedikt Freisen、Stanislav Motylkov、Katayama Hirofumi MZ 和其他作者的版权声明。2026-12-28 的修改加入私有笔画管道、文档读回和独立指针，禁用自动激活和原程序注册表读写。按 LGPL-2.0-or-later 发布，许可见 `resources/bin/freefall/RPaint-LICENSE.txt`。同目录的 `RPaint-source.tar.gz` 包含对应的完整修改源码与 `compile-paint.ps1`，可使用 MSVC、ATL 和 Windows SDK 在解压目录重新编译。替换独立可执行程序时，请将新文件的 SHA-256 十六进制摘要写入同目录的 `RPaint-SHA256`。

## Bundled UI code fonts

JetBrains Mono 2.304 (normal weights 400 and 500) is bundled from the [official JetBrains repository](https://github.com/JetBrains/JetBrainsMono/tree/cd5227bd1f61dff3bbd6c814ceaf7ffd95e947d9), Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono), under the SIL Open Font License 1.1. The upstream WOFF2 files are unmodified.

The full license and copyright notice are included in `src/renderer/public/fonts/JetBrainsMono-OFL.txt`; pinned source URLs, sizes and SHA-256 checksums are in the adjacent `manifest.json`. Vite copies the entire directory to `dist/renderer/fonts/`, included by electron-builder's `dist/**/*` rule. These fonts remain under OFL-1.1 when distributed with the application.

## ZCode / Vercel ai-elements terminal design

The chat command output panel is adapted from `E:\ZCode\packages\ui\src\components\ai-elements\terminal.tsx`. That component is derived from Vercel ai-elements, Copyright 2023 Vercel, Inc., licensed under Apache-2.0. ZCode's repository is also licensed under Apache-2.0. The adapted panel retains the source attribution; the full Apache-2.0 license text is included in `LICENSES/Apache-2.0.txt` and available at [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).

ANSI output rendering uses `ansi-to-react` 6.2.6 (BSD-3-Clause).

## ZCode file tool interfaces

The `Read`, `Write`, `Edit`, `Glob`, and `Grep` tool interfaces and behavior are adapted from `E:\ZCode\apps\zcode-cli\packages\core\src\tool\handlers` and `E:\ZCode\apps\zcode-cli\packages\contracts\src\tools`. ZCode is licensed under Apache-2.0. The full license text is included in `LICENSES/Apache-2.0.txt` and available at [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).

## Git for Windows MinGit 2.55.0.3

Windows release builds include [Git for Windows MinGit 2.55.0.3](https://github.com/git-for-windows/git/releases/tag/v2.55.0.windows.3) only as a fallback when the user's system Git is unavailable. The archive is downloaded from the official Git for Windows release and SHA-256 verified before packaging.

Git for Windows and Git are distributed under GPL-2.0. The bundled MinGit archive retains its own license files. Source and license information are available from the [Git for Windows project](https://github.com/git-for-windows/git).
