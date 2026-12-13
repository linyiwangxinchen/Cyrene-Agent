// Build on Ubuntu x64, then validate the resulting bundle on CentOS 7.9.
// Private libraries are isolated to packaged ELF files, never installed globally.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, chmod, copyFile, mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('A native Linux x64 build is required');
const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const output = process.argv[2] && path.resolve(process.argv[2]);
if (!output) throw new Error('Usage: node scripts/packaging/create-centos7-portable.mjs <directory-outside-repository> [--resume]');
const relativeOutput = path.relative(source, output);
if (!relativeOutput || (!relativeOutput.startsWith('..' + path.sep) && relativeOutput !== '..' && !path.isAbsolute(relativeOutput))) throw new Error('Output must be outside the source repository');
const run = (command, args, options = {}) => execFileSync(command, args, { encoding: 'utf8', ...options });
if (process.argv.includes('--resume')) {
  const prior = JSON.parse(await readFile(path.join(output, 'BUILD-INFO.json'), 'utf8'));
  if (prior.platform !== process.platform || prior.arch !== process.arch || prior.node !== process.version) throw new Error('Cannot resume a different runtime build');
} else {
  run(process.execPath, [path.join(source, 'scripts/packaging/create-linux-portable.mjs'), output], { cwd: source, stdio: 'inherit' });
}
const runtime = path.join(output, 'runtime');
const libraries = path.join(runtime, 'lib');
await mkdir(libraries, { recursive: true });
await copyFile(run('which', ['patchelf']).trim(), path.join(runtime, 'patchelf'));
await chmod(path.join(runtime, 'patchelf'), 0o755);

const elfFiles = [];
async function walk(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, item.name);
    if (item.isDirectory()) { if (file !== libraries) await walk(file); continue; }
    if (!item.isFile()) continue;
    const descriptor = await open(file, 'r');
    const header = Buffer.alloc(20);
    try { await descriptor.read(header, 0, header.length, 0); } finally { await descriptor.close(); }
    if (header.readUInt32BE(0) === 0x7f454c46 && header[4] === 2 && header.readUInt16LE(18) === 62) elfFiles.push(file);
  }
}
await walk(output);
const copied = new Map();
const missing = new Set();
async function collect(file) {
  let dependencies;
  try { dependencies = run('ldd', [file], { env: { ...process.env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (error) { dependencies = String(error.stdout || ''); }
  for (const line of dependencies.split('\n')) {
    const absent = line.match(/^\s*(\S+) => not found/);
    if (absent) missing.add(`${path.relative(output, file)}: ${absent[1]}`);
    const match = line.match(/=> (\/\S+) \(/) || line.match(/^\s*(\/\S+) \(/);
    if (!match) continue;
    const resolved = match[1];
    // Native packages carry their own libraries and retain their original RPATH.
    if (resolved.startsWith(output + path.sep)) continue;
    const name = path.basename(resolved);
    if (copied.has(name)) continue;
    copied.set(name, resolved);
    await copyFile(resolved, path.join(libraries, name));
    await collect(resolved);
  }
}
for (const file of elfFiles) await collect(file);
// NSS loads these modules dynamically, so ldd cannot enumerate them.
for (const name of ['libnss_files.so.2', 'libnss_dns.so.2', 'libresolv.so.2', 'libsoftokn3.so', 'libfreeblpriv3.so', 'libnssckbi.so']) {
  const candidates = [`/lib/x86_64-linux-gnu/${name}`, `/usr/lib/x86_64-linux-gnu/${name}`];
  for (const candidate of candidates) {
    try { await access(candidate); } catch { continue; }
    if (!copied.has(name)) { copied.set(name, candidate); await copyFile(candidate, path.join(libraries, name)); await collect(candidate); }
    break;
  }
}
if (missing.size) throw new Error(`Missing build dependencies:\n${[...missing].join('\n')}`);
await access(path.join(libraries, 'ld-linux-x86-64.so.2'));
// RUNPATH is not transitive. Give each private dependency its own library path,
// including modules such as NSS which are opened dynamically by Chromium.
for (const name of copied.keys()) {
  if (!['ld-linux-x86-64.so.2', 'libc.so.6'].includes(name)) elfFiles.push(path.join(libraries, name));
}
const manifest = [];
for (const file of elfFiles) {
  if (file === path.join(output, 'cyrene-web')) continue;
  let interpreter = '';
  try { interpreter = run('patchelf', ['--print-interpreter', file], { stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  let rpath;
  try { rpath = run('patchelf', ['--print-rpath', file], { stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (error) {
    if (String(error.stderr).includes("cannot find section '.dynamic'")) continue; // Static helpers need no interpreter/RPATH.
    throw error;
  }
  if (/[\t\r\n]/.test(file + rpath)) throw new Error(`Unsupported path/RPATH: ${file}`);
  manifest.push(`${interpreter ? 'executable' : 'library'}\t${path.relative(output, file)}\t${rpath || '-'}`);
}
await writeFile(path.join(runtime, 'elf-manifest.tsv'), manifest.join('\n') + '\n');
await copyFile(path.join(source, 'scripts/packaging/prepare-linux-compat.sh'), path.join(runtime, 'prepare.sh'));
await chmod(path.join(runtime, 'prepare.sh'), 0o755);
const infoFile = path.join(output, 'BUILD-INFO.json');
const info = JSON.parse(await readFile(infoFile, 'utf8'));
run('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-static', `-DCYRENE_VERSION="${info.version}"`, path.join(source, 'scripts/packaging/linux-compat-launcher.c'), '-o', path.join(output, 'cyrene-web')]);
await chmod(path.join(output, 'cyrene-web'), 0o755);
const notices = path.join(output, 'LICENSES/linux-runtime');
await mkdir(notices, { recursive: true });
const systemPackages = new Set(['patchelf', 'libc6', 'libstdc++6', 'libgcc-s1']);
for (const original of copied.values()) {
  let ownership;
  try { ownership = run('dpkg-query', ['-S', original], { stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { try { ownership = run('dpkg-query', ['-S', `*/${path.basename(original)}`], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch {} }
  if (ownership) systemPackages.add(ownership.trim().split('\n')[0].split(': /')[0]);
}
const licenses = [];
for (const owner of systemPackages) {
  const name = owner.split(':')[0];
  try { await copyFile(`/usr/share/doc/${name}/copyright`, path.join(notices, `${name}.copyright`)); licenses.push(name); } catch {}
}
for (const name of ['LGPL-2.1', 'GPL-2', 'GPL-3', 'LGPL-3']) {
  try { await copyFile(`/usr/share/common-licenses/${name}`, path.join(notices, name)); } catch {}
}
await writeFile(path.join(runtime, 'LIBRARIES.json'), JSON.stringify({ libraries: [...copied].map(([name, origin]) => ({ name, origin })), packages: [...systemPackages], licenseFiles: licenses }, null, 2) + '\n');
info.target = 'CentOS 7.9 x86_64';
info.compatibility = { strategy: 'static bootstrap, private ELF interpreter and isolated runtime libraries', systemLibcModified: false, relocatable: true, preparationRequiresWritableDirectory: true, elfCount: manifest.length, libraryCount: copied.size };
if (process.env.CYRENE_SOURCE_COMMIT) info.commit = process.env.CYRENE_SOURCE_COMMIT;
if (process.env.CYRENE_SOURCE_DIFF_SHA256) info.sourceDiffSha256 = process.env.CYRENE_SOURCE_DIFF_SHA256;
if (process.env.CYRENE_SOURCE_ARCHIVE_SHA256) info.sourceArchiveSha256 = process.env.CYRENE_SOURCE_ARCHIVE_SHA256;
info.packagingSources = {};
for (const name of ['create-centos7-portable.mjs', 'create-linux-portable.mjs', 'create-web-runtime.mjs', 'linux-compat-launcher.c', 'linux-web-launcher.c', 'prepare-linux-compat.sh']) {
  info.packagingSources[name] = createHash('sha256').update(await readFile(path.join(source, 'scripts/packaging', name))).digest('hex');
}
info.buildSources = {};
for (const name of ['headless-core.mjs', 'headless-electron-bridge.cjs']) {
  info.buildSources[name] = createHash('sha256').update(await readFile(path.join(source, 'scripts/build', name))).digest('hex');
}
await writeFile(infoFile, JSON.stringify(info, null, 2) + '\n');
await writeFile(path.join(output, 'install-system-deps.sh'), '#!/bin/sh\nset -eu\nprintf "%s\\n" "This CentOS bundle includes private runtime libraries. No system libc installation is needed."\ncommand -v flock >/dev/null || { echo "Install util-linux (flock) with your system package manager." >&2; exit 1; }\n');
await writeFile(path.join(output, 'WEB-RELEASE.txt'), 'Cyrene Web CentOS 7.9 x86_64 portable bundle. Keep the complete directory. Bundled Node.js, npm/npx, Chromium and private runtime libraries; no system Node.js or libc upgrade required. See README-LINUX.md and BUILD-INFO.json.\n');
await writeFile(path.join(output, 'README-LINUX.md'), `# Cyrene Web — CentOS 7.9 x86_64\n\n版本 ${info.version}，源码 ${info.commit}。\n\n这是 Linux/Web 服务版，通过浏览器访问；整个目录必须保留。内含 Node.js ${info.node}、生产依赖、两套 Chromium、角色资源和独立运行库，无需安装 Node.js/pnpm，也无需升级系统 glibc。兼容库只供包内程序使用。构建环境和兼容库信息见 BUILD-INFO.json。\n\n## 启动\n\n解压到普通用户拥有的目录。首次启动及移动目录后的第一次启动会准备 ELF 路径，因此安装目录此时必须可写；运行期间请勿移动目录。CentOS 标准安装自带 bash、coreutils 和 util-linux（flock）。工作任务使用 Git 时还需系统 git。\n\n\`\`\`bash\nexport CYRENE_DATA_DIR="$HOME/.local/share/cyrene-agent"\nexport CYRENE_WEB_HOST=127.0.0.1\nexport CYRENE_WEB_PORT=4317\n./cyrene-web\n\`\`\`\n\n浏览器打开 http://127.0.0.1:4317。首次启动按终端的一次性 setup token 初始化管理员。用 curl -fsS http://127.0.0.1:4317/readyz 核验服务就绪。远程使用请由 HTTPS 反向代理转发到 127.0.0.1:4317；需要监听其他网卡时设置 CYRENE_WEB_HOST。模型、渠道、用户资料和工作区需要自行配置，包内不含个人账号或对话。\n\n## systemd 与更新\n\nExecStart 指向解压目录里的 cyrene-web，WorkingDirectory 指向该目录，User 指定目录所有者；Environment 设置 CYRENE_DATA_DIR、CYRENE_WEB_HOST 和 CYRENE_WEB_PORT。SIGTERM 会正常落盘退出。\n\n升级先停止服务并备份数据，解压新版本到新目录，继续使用原 CYRENE_DATA_DIR，修改 systemd 路径后启动。数据目录不要放在发行目录内。\n\n\`\`\`bash\n./cyrene-web --version\n./cyrene-web --node --version\n\`\`\`\n\n## 兼容性\n\n仅适用于 x86_64/glibc Linux。浏览器使用系统 CA 证书与字体，建议安装 ca-certificates、fontconfig 和中文字体。内置浏览器对内核权限的要求独立于服务启动；容器或 root 账号可能需要调整浏览器沙箱配置。请在目标环境中分别核验服务与浏览器。\n\n运行库许可与来源见 LICENSES/linux-runtime、runtime/LIBRARIES.json；glibc 等组件的可重分发源码可通过 Ubuntu Noble 对应源包取得（https://archive.ubuntu.com/ubuntu/pool/main/g/glibc/）。\n`);
console.log(JSON.stringify(info, null, 2));
