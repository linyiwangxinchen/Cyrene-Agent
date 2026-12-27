import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { stageBundledPlugins } from './bundled-plugins.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
await build({
  entryPoints: [path.join(root, 'src/server/core/worker.ts')], outfile: path.join(root, 'dist/headless/core.cjs'),
  bundle: true, platform: 'node', target: 'node24', format: 'cjs', packages: 'external', sourcemap: true,
  define: { __CYRENE_WEB_ONLY__: "true" },
  alias: { electron: path.join(root, 'src/server/core/platform.ts') },
  plugins: [{ name: 'browser-music-output', setup(build) { build.onResolve({ filter: /mpv-controller$/ }, args => args.importer.endsWith('music-service.ts') ? { path: path.join(root, 'src/server/core/web-music-player.ts') } : undefined); } }],
  external: ['electron-updater'],
});
await build({ entryPoints: [path.join(root, 'src/main/knowledge-base/knowledge-index-worker.ts')], outfile: path.join(root, 'dist/headless/knowledge-index-worker.js'), bundle: true, platform: 'node', target: 'node24', format: 'cjs', packages: 'external' });
// The bundled database client resolves its worker beside core.cjs. Ship the
// compiled worker so production releases do not need TypeScript or esbuild.
await build({ entryPoints: [path.join(root, 'src/main/storage/conversation-database-worker.ts')], outfile: path.join(root, 'dist/headless/conversation-database-worker.js'), bundle: true, platform: 'node', target: 'node24', format: 'cjs', packages: 'external' });
await build({ entryPoints: [path.join(root, 'src/main/rag/local-transformer-worker.ts')], outfile: path.join(root, 'dist/headless/local-transformer-worker.js'), bundle: true, platform: 'node', target: 'node24', format: 'cjs', packages: 'external' });
await cp(path.join(root, 'src/main/plugin-panel'), path.join(root, 'dist/plugin-panel'), { recursive: true });
await stageBundledPlugins(path.join(root, 'dist/plugins'));
// The unbundled HTTP server reaches shared adapters and model helpers too.
// Scope its Electron compatibility package to this Web build directory.
const bridge = path.join(root, 'dist/server/node_modules/electron');
await mkdir(bridge, { recursive: true });
await cp(path.join(root, 'scripts/build/headless-electron-bridge.cjs'), path.join(bridge, 'index.cjs'));
await writeFile(path.join(bridge, 'package.json'), JSON.stringify({ name: 'electron', version: '0.0.0-headless', private: true, main: 'index.cjs' }) + '\n');
