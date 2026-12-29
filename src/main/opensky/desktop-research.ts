import { lstat, readdir, realpath } from "node:fs/promises";
import { join, normalize, parse } from "node:path";
import type { NativeImage } from "electron";
import { previewAddress, publicPreview } from "./public-preview";
import { loadReference } from "../freefall/pencil-session";
import { characterArt } from "./character-art";
import { fullLengthDrawing } from "../freefall/pencil-job";

export type ResearchResult = {
  notes: string[];
  images: NativeImage[];
  sources?: string[];
  hasResults?: boolean;
  origin?: "publisher" | "generated";
};
export type Research = (topic: string, drawing: boolean, signal: AbortSignal) => Promise<ResearchResult>;
export const newDrawing = (task: string) =>
  /绘制|画一|画出|画个|帮我画|画张|画幅|照着画|画(?!图|稿|布)[^，。,.\s]{2,12}的(?:全身|半身)?(?:素描|画像|立绘|肖像|插画|彩铅)|(?:^|[,，。\s])(?:draw|sketch|paint)\s+(?:a |an |the |me )/i.test(
    task,
  ) &&
  !/不(?:要|用|许|必)?(?:画|绘|新建|另开)|禁止.{0,4}(?:画|绘|新建|另开)|现有|原图上|这张图上|在原(?!生画图)|继续画|修改|编辑|涂掉|擦除|[不别]换纸|existing|edit |do not draw|don't draw/i.test(
    task,
  );
export const wantsPaint = (task: string) =>
  /(?:打开|启动|用|在|进入|切到|系统|原生|微软|windows|win)\s*(?:系统|自带的?|微软|原生|windows\s*)?画图|\b(?:mspaint|ms paint|microsoft paint|open paint)\b/i.test(
    task,
  );
export const needsReference = (text: string) =>
  /参考|立绘|出自|出处|原作|人物|角色|外观|样貌|形象|资料|示例|素材|官网|彩铅|reference|character|appearance|source material/i.test(
    text,
  );
const sensitive =
  /(?:不要|禁止|别|无需|不许|不准|不要再|不能|不得|不允许).{0,8}(?:联网|在线|外网|上网|搜|查询|查找)|离线|仅本地|只用本地|保密|私密|隐私|密钥|密码|令牌|身份证|验证码|银行卡|token|sk-|passw|api.?key|offline|private|without (?:web|search)|do not search/i;
export function groundedTopic(input: string, original: string) {
  const topic = input.normalize("NFKC").trim();
  if (
    !/^[\p{L}\p{N}][\p{L}\p{N} ·_-]{1,39}$/u.test(topic) ||
    !/\p{L}/u.test(topic) ||
    /\d{6}|[a-z0-9_-]{24}/i.test(topic) ||
    sensitive.test(topic)
  )
    return;
  const source = original
    .slice(0, 8000)
    .normalize("NFKC")
    .replace(/\S*(?:https?:\/\/|[a-z]:[\\/]|@|sk-|[\\\/])\S*/gi, " ");
  if (!source.toLowerCase().includes(topic.toLowerCase())) return;
  return topic;
}
export function drawingTopic(task: string) {
  if (!newDrawing(task)) return;
  const match =
    task.match(/[「“『"]([^」”』"]{2,32})[」”』"]/) ??
    task.match(
      /(?:绘制|画出|画(?!图|稿|布)|绘(?!画))(?:一?[幅张个份])?\s*([\p{L}\p{N}· ]{2,28}?)\s*(?:的|角色|立绘|全身|彩铅|素描|肖像|插画|画像|[，,。]|$)/u,
    ) ??
    task.match(/生成(?:一张)?\s*([\p{L}\p{N}· ]{2,28}?)的(?:全身|半身)?参考图/u);
  return match && !/^(?:图|画|画图|空白|画布|二次元|人物|角色|一张)$/.test(match[1].trim())
    ? groundedTopic(match[1], task)
    : undefined;
}
export function generationPlan(task: string, automatic: boolean) {
  const whole = fullLengthDrawing(task);
  const explicit =
    /先(?:用)?(?:通用)?(?:图像|图片)?生成.{0,32}参考图|用通用图像生成|generate (?:a )?reference/i.test(task);
  if (
    (!explicit && !(automatic && whole)) ||
    sensitive.test(task) ||
    /(?:别|不|禁止|无需|避免|勿).{0,8}(?:生成|生图|调用图像)|只用.{0,6}(原图|官方|官网)|no generation|do not generate/i.test(
      task,
    )
  )
    return;
  const subject = drawingTopic(task);
  const needSource = /(?:查|找|搜|参考).{0,20}(?:官方|官网|立绘|资料)|(?:官网|官方).{0,10}(?:查|找|搜)/.test(
    task,
  );
  return subject ? { subject, whole, explicit, ...(needSource ? { needSource: true } : {}) } : undefined;
}
type Access = {
  root?: string;
  allowed: (id: "list_dir" | "read_image" | "web_search" | "read_image_url" | "fetch_url") => boolean;
  search?: (query: string, signal: AbortSignal) => Promise<string>;
};

async function workspaceImages(root: string, topic: string, signal: AbortSignal) {
  // Only the bound workspace and its immediate reference folders. Never let a
  // model provide a directory, glob, URL or path, even when access is "full".
  if (!/^[a-z]:[\\/]/i.test(root) && process.platform === "win32") return [];
  if (normalize(root) === parse(root).root || (await realpath(root)) !== normalize(root)) return [];
  const images: NativeImage[] = [];
  for (const name of ["", "references", "reference", "assets", "参考图", "素材", "图片"]) {
    signal.throwIfAborted();
    const directory = join(root, name);
    if (
      !(await lstat(directory).catch(() => undefined))?.isDirectory() ||
      (await realpath(directory)) !== directory
    )
      continue;
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.slice(0, 1000)) {
      if (
        entry.name.startsWith(".") ||
        !entry.isFile() ||
        !/\.(?:png|jpe?g)$/i.test(entry.name) ||
        !entry.name.normalize("NFKC").toLowerCase().includes(topic.toLowerCase())
      )
        continue;
      const file = join(directory, entry.name);
      if ((await realpath(file)) !== file || (await lstat(file)).nlink !== 1) continue;
      signal.throwIfAborted();
      const image = await loadReference(file).catch(() => undefined);
      if (image) images.push(image);
      if (images.length >= 3) return images;
    }
  }
  return images;
}

export async function findMaterial(
  task: string,
  topic: string,
  drawing: boolean,
  access: Access,
  signal: AbortSignal,
): Promise<ResearchResult> {
  signal.throwIfAborted();
  const notes: string[] = [],
    images: NativeImage[] = [];
  const subject = groundedTopic(topic, task);
  if (!subject)
    return { notes: ["只能查找用户指令中的公开主题词。不能把画面、文件、路径或账号信息用作查询。"], images };
  if (
    drawing &&
    !/不要.{0,6}(?:工作区|本地)|禁止.{0,6}(?:工作区|本地)|仅联网/i.test(task) &&
    access.root &&
    access.allowed("list_dir") &&
    access.allowed("read_image")
  ) {
    const local = await workspaceImages(access.root, subject, signal).catch(() => []);
    signal.throwIfAborted();
    for (const image of local) {
      images.push(image);
      notes.push(
        "参考图 " + images.length + " 来自本次工作区，文件名含主题词。请核对图像，不能仅凭文件名断定来源。",
      );
    }
    if (images.length) return { notes, images };
    notes.push("当前工作区未找到匹配的参考图。");
  }
  if (sensitive.test(task) || !access.search || !access.allowed("web_search")) {
    notes.push("本次未使用联网搜索。根据已有信息继续，不能假称查过官网。");
    return { notes, images };
  }
  // A static catalogue can be matched locally without sending the task or the subject.
  if (
    drawing &&
    /官方|立绘|角色|原作|全身|official|character|full[ -]?(body|length)/i.test(task) &&
    access.allowed("fetch_url") &&
    access.allowed("read_image_url")
  ) {
    const match = await characterArt(subject, signal, fullLengthDrawing(task)).catch(() => undefined);
    signal.throwIfAborted();
    if (match) return match;
  }
  const query = subject + (drawing ? " 角色 官方立绘 人物介绍" : "");
  signal.throwIfAborted();
  const raw = await access.search(query, signal);
  signal.throwIfAborted();
  const output = JSON.parse(raw);
  if (!Array.isArray(output?.results)) throw Error("无可用的检索结果");
  const urls: URL[] = [];
  const sources: string[] = [];
  for (const row of output.results.slice(0, 6)) {
    if (typeof row?.url !== "string" || typeof row.title !== "string") continue;
    const url = previewAddress(row.url);
    if (!url) continue;
    const text = [row.title, typeof row.snippet === "string" ? row.snippet : ""]
      .join(" ")
      .replace(/\s+/g, " ")
      .slice(0, 380);
    notes.push("检索资料（" + url.hostname + "） " + text);
    if (drawing && (text.toLowerCase().includes(subject.toLowerCase()) || /官方|official/i.test(text)))
      urls.push(url);
  }
  const hasResults = notes.length > 0;
  if (!hasResults) notes.push("未检索到相关资料。");
  if (urls.length && access.allowed("read_image_url")) {
    const canReadPage = access.allowed("fetch_url");
    const previews = await Promise.all(
      urls.slice(0, 3).map((url) => publicPreview(url, signal, canReadPage).catch(() => undefined)),
    );
    signal.throwIfAborted();
    previews.forEach((image, i) => {
      if (image) {
        images.push(image);
        sources.push(urls[i].href);
        notes.push(
          "参考图 " +
            images.length +
            " 来自 " +
            urls[i].hostname +
            " 的公开预览，请核对角色，跳过网站标志或无关图片。",
        );
      }
    });
  }
  return { notes, images, sources, hasResults };
}
