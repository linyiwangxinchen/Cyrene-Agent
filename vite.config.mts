import { defineConfig, type Plugin } from "vite";
import { readFileSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { resolve } from "path";
import react from "@vitejs/plugin-react";
// Streamdown 的预置布局使用 Tailwind 工具类。样式文件以 sd 前缀和局部容器隔离，
// 因此插件需要参与正式渲染构建，但不会引入全局 preflight 或产品 utility class 习惯。
import tailwindcss from "@tailwindcss/vite";

/**
 * Inject the app version (read from package.json) into any HTML that
 * contains the placeholder `<span data-app-version></span>`.
 *
 * Replaces the placeholder with `昔涟 v<version>`, matching the existing
 * display format. Keeping the prefix in the plugin (rather than the HTML)
 * means the version is the only thing that ever changes.
 */
function appVersionPlugin(): Plugin {
  const pkg = JSON.parse(
    readFileSync(resolve(import.meta.dirname, "package.json"), "utf8"),
  ) as { version: string };
  const versionText = `昔涟 v${pkg.version}`;
  return {
    name: "cyrene-app-version",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return html.replace(
          /<span data-app-version><\/span>/g,
          `<span data-app-version>${versionText}</span>`,
        );
      },
    },
  };
}

/**
 * 生成 React 渲染页的 Content-Security-Policy。
 * - script-src 只允许 'self'，明确不含 'unsafe-eval'
 * - style-src 保留 'unsafe-inline'，兼容 Ant Design 的 CSS-in-JS 运行时样式
 * - 字体随包加载，style-src 和 font-src 不再放行远程字体服务
 * - frame-ancestors 只在 HTTP 响应头中生效，经 <meta> 传递会被浏览器忽略，故不写入
 * - 开发环境额外放行 Vite 热更新所需的 localhost 连接源
 */
function reactRendererCsp(isDev: boolean): string {
  const connectSrc = isDev
    ? "'self' http://localhost:* ws://localhost:* https: wss:"
    : "'self' https: wss:";
  return [
    "default-src 'self'",
    "form-action 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    // local-sticker / moment-media 是贴图与动态配图的本地自定义协议，
    // 必须显式放行，否则动态里 user_attachment 图片和贴图都会被 CSP 拦截
    "img-src 'self' data: blob: https: local-sticker: moment-media:",
    "font-src 'self' data:",
    `connect-src ${connectSrc}`,
    "media-src 'self' data: blob: https:",
    "worker-src 'self' blob:",
    // 插件设置面板经 cyrene-plugin:// 自定义协议以 iframe 挂载，需在 frame-src 放行；
    // 否则 default-src 'self' 会拦截面板加载（ERR_BLOCKED_BY_CSP）。
    "frame-src 'self' cyrene-plugin:",
    "object-src 'none'",
    "base-uri 'self'",
  ].join("; ");
}

/** 只对 React 渲染页注入 CSP meta 标签的 Vite 插件 */
function reactRendererCspPlugin(): Plugin {
  return {
    name: "cyrene-react-renderer-csp",
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        const isReactPage = ctx.path === "/react/" || ctx.path.endsWith("/react/index.html");
        if (!isReactPage) return html;
        const content = reactRendererCsp(Boolean(ctx.server));
        return html.replace(
          '<meta charset="UTF-8" />',
          `<meta charset="UTF-8" />\n  <meta http-equiv="Content-Security-Policy" content="${content}" />`,
        );
      },
    },
  };
}

/**
 * 性能基线 harness 的专用构建开关（普通构建完全不受影响）：
 * - CYRENE_PERF_HARNESS=1：入口只保留 react-perf 页（构建快、产物独立）；
 * - CYRENE_PERF_PROFILE=1：把 react-dom/client 替换为 react-dom/profiling，
 *   生产构建下 <Profiler onRender> 才会产出数据（通道 A 专用）；
 * - CYRENE_PERF_OUT_DIR：runner 指定产物目录（相对项目根），默认 dist/renderer。
 *   注意：只 alias react-dom/client，不能动裸 "react-dom"——React 19.2 的
 *   react-dom-profiling.profiling.js 内部 require("react-dom") 获取共享
 *   internals 单例，把主入口也指向 profiling 会造成循环 require，
 *   internals 变 undefined 后页面直接崩溃（Cannot read properties of
 *   undefined (reading 'd')）。
 */
const isPerfHarnessBuild = process.env.CYRENE_PERF_HARNESS === "1";
const isPerfProfileBuild = process.env.CYRENE_PERF_PROFILE === "1";
const perfOutDir = process.env.CYRENE_PERF_OUT_DIR;

// Include copied public/ files as well as Rollup output. Limit concurrent work
// so small Linux builders don't hold the whole renderer in memory a second time.
function precompressRenderer(): Plugin {
  const compressBr = promisify(brotliCompress);
  const compressGz = promisify(gzip);
  let outDir: string;
  return {
    name: "cyrene-precompress-renderer",
    apply: "build",
    configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
    async writeBundle() {
      if (isPerfHarnessBuild) return;
      const files = (await readdir(outDir, { recursive: true, withFileTypes: true }))
        .filter(entry => entry.isFile() && /\.(?:m?js|css|html|svg|json)$/i.test(entry.name));
      const worker = async () => {
        for (let entry; (entry = files.pop());) {
          const file = resolve(entry.parentPath, entry.name);
          const input = await readFile(file);
          const br = await compressBr(input, { params: { [constants.BROTLI_PARAM_QUALITY]: 7 } });
          await writeFile(file + ".br", br);
          await writeFile(file + ".gz", await compressGz(input, { level: 9 }));
        }
      };
      await Promise.all([worker(), worker()]);
    },
  };
}

// Only expose URLs here. The gate decides whether to hint the static files.
// Running the application module before authentication would install IPC.
function webPrefetchHints(): Plugin {
  return {
    name: "cyrene-web-prefetch-hints",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        if (!ctx.path.endsWith("/web/index.html") || !ctx.bundle) return;
        const hints = Object.keys(ctx.bundle).filter(file =>
          /^assets\/(?:WebWorkspace|core-transport|styles)-[\w-]+\.(?:css|js)$/.test(file),
        );
        return hints.map(file => ({
          tag: "meta", attrs: { name: "cyrene-workspace-asset", content: "../" + file },
        }));
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), appVersionPlugin(), reactRendererCspPlugin(), tailwindcss(), precompressRenderer(), webPrefetchHints()],
  define: { __CYRENE_WEB_ONLY__: JSON.stringify(process.env.CYRENE_WEB_ONLY === "1" || process.platform !== "win32" || process.arch !== "x64") },
  root: resolve(import.meta.dirname, "src/renderer"),
  base: "./",
  resolve: { alias: [
    { find: /^electron$/, replacement: resolve(import.meta.dirname, "src/renderer/web/core-transport.ts") },
    ...(isPerfProfileBuild ? [{ find: /^react-dom\/client$/, replacement: "react-dom/profiling" }] : []),
  ] },
  build: {
    outDir: perfOutDir ? resolve(import.meta.dirname, perfOutDir) : resolve(import.meta.dirname, "dist/renderer"),
    emptyOutDir: true,
    // Web targets are modern Chromium browsers. Let native modulepreload handle
    // dependency fetching instead of shipping Vite's compatibility polyfill on
    // every entry, which matters when the first request crosses a tunnel.
    modulePreload: { polyfill: false },
    rolldownOptions: {
      // Keep small icons shared by multiple routes in one request. Route-only
      // icons stay in their own view; the authentication entry uses inline SVG.
      output: { codeSplitting: { groups: [{
        name: "workspace-icons",
        test: /[\\/]lucide-react[\\/]dist[\\/]esm[\\/]icons[\\/]/,
        minShareCount: 2,
        includeDependenciesRecursively: false,
      }] } },
      input: isPerfHarnessBuild
        ? {
            "chat-perf": resolve(import.meta.dirname, "src/renderer/react-perf/index.html"),
          }
        : {
            renderer: resolve(import.meta.dirname, "src/renderer/index.html"),
            stickers: resolve(import.meta.dirname, "src/renderer/sticker-manager/index.html"),
            "call-react": resolve(import.meta.dirname, "src/renderer/call-react/index.html"),
            "chat-react": resolve(import.meta.dirname, "src/renderer/react/index.html"),
            music: resolve(import.meta.dirname, "src/renderer/music/index.html"),
            web: resolve(import.meta.dirname, "src/renderer/web/index.html"),
            ...(process.env.CYRENE_WEB_ONLY === "1" || process.platform !== "win32" || process.arch !== "x64" ? {} : {
              "freefall-overlay": resolve(import.meta.dirname, "src/renderer/freefall-overlay/index.html"),
              "tray-menu": resolve(import.meta.dirname, "src/renderer/tray-menu/index.html"),
            }),
            toast: resolve(import.meta.dirname, "src/renderer/toast/index.html"),
            "learn-exam": resolve(import.meta.dirname, "src/renderer/learn-exam.html"),
          },
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
