import type { ChatMessage } from "./types";

/** Run-local only. An index is resolved by the host, never a path or URL supplied by a model. */
export interface UserImageReferences {
  mode: "edit" | "optional" | "exclude";
  count: number;
  minimum: number;
  /** A user's explicit “only the second photo” takes precedence over a model's defaults. */
  onlyIndex?: number;
  read(index: number): string | undefined;
}

interface Sources {
  text: string;
  current: boolean;
  adjacent: boolean;
  images: Array<() => string | undefined>;
}

interface HostImages {
  text: string;
  current: readonly { filePath?: string }[];
  scope?: string;
  readFile(filePath: string): string | undefined;
}

function textOf(message: ChatMessage): string {
  if (!Array.isArray(message.content)) return message.content ?? "";
  return message.content.filter(part => part.type === "text").map(part => part.text).join("\n");
}

export function isStandaloneUpload(text: string): boolean {
  const content = text.replace(/^\[群聊发送者：[^\n]*\]\r?\n/u, "").trim();
  return /^(?:\[(?:微信)?图片\]|【(?:微信)?图片】|\[image\])?$/iu.test(content);
}

export function sameUploadBatch(previous: number | undefined, next: number | undefined): boolean {
  return previous != null && next != null && next >= previous && next - previous <= 5 * 60_000;
}

// A tool flag on its own cannot authorize sending an old upload. Classify the
// actual request, before tool output, attachment paths or captions are added.
function editIntent(text: string, adjacent: boolean): UserImageReferences["mode"] {
  if (/(?:不要?|别|无需|不用|不必|不再)再?(?:参考|使用|用|带上|依照|沿用|基于|结合|看).{0,12}(?:图|照|附件)/u.test(text)
    || /(?:忽略|无视).{0,10}(?:图|照|附件)|(?:图|照).{0,6}无关|从零(?:开始)?(?:画|生成|创作)|纯文生图/u.test(text)
    || /\b(?:ignore|without|do not use|don't use)\b.{0,24}\b(?:image|photo|attachment)s?\b/iu.test(text)) return "exclude";

  const original = /原图|原照|原图片|参考图|底图|(?:这|那|该|此)(?:张|幅|个)?图/u;
  const pointer = /(?:这|那|刚才|刚发|上面|之前|上传|发来|发的|附上|第[一二三四五六七八九十\d]+|上一|前一|最后).{0,8}(?:张图|张照片|张相片|图片|图像|照片|相片|幅图)/u;
  const edit = /修改|编辑|调整|美化|修复|精修|修一下|裁剪|加工|翻新|重绘|重画|合成|合并|拼接|替换|改成|改为|换成|转成|去掉|去除|移除|抹掉|只改|只修/u;
  const reference = /参考|基于|按照|根据|沿用|照着|保留/u;
  const picture = /图像|图片|照片|相片|截图|自拍|画面|这张|那张|上一张|第[一二三四五六七八九十\d]+张/u;
  if (/图生图|改图|修图|抠图|扩图|P图|修照片|换底色|证件照换底|(?:换|替换|更换)(?:一下|个)?背景|(?:去掉|去除)水印/iu.test(text)
    || original.test(text) || pointer.test(text) || /(?:只|仅)(?:用|改|修|使用|参考)(?:第.{1,3}|最后一)张/u.test(text)
    || (picture.test(text) && (edit.test(text) || reference.test(text) || /(?:改|修|调|P)(?:这|那|第|我|上)/iu.test(text)))
    || /(?:图|照|相片)(?:里|中|上)的|(?:请|只|帮我|给我)?(?:改|修|调|P)(?:一下|一改|一修)/iu.test(text) && adjacent
    || /\b(?:edit|retouch|modify|crop|recolor|combine|merge|use|restore|based on)\b.{0,40}\b(?:image|photo|picture|upload|attachment|screenshot)s?\b/iu.test(text)
    || /(?:画像|写真).{0,10}(?:編集|変更|加工|修正)/u.test(text)) return "edit";

  // Short instructions like “只换背景” apply to an attached image or the
  // immediately preceding upload, never an arbitrary old turn.
  if (!adjacent || /修改代码|调整代码|编辑文档|合并文件|合并文档|加工数据|修复(?:程序|错误|bug)/iu.test(text)) return "optional";
  const detail = /背景|底色|颜色|发色|衣服|字体|画风|姿势|构图|表情|水印|滤镜|亮度|对比度|饱和度|分辨率|尺寸|五官|主体/u;
  if (edit.test(text) || /(?:变得|变成|变亮|变暗|加上|加个|放个|加一|换个|再调|清晰一点|美颜|拼在一起|处理一下|拼起来|合在一起)/u.test(text)
    || (detail.test(text) && /改|换|调|变|删|加|保留|不动|不变/u.test(text))
    || /(?:把|将|给|在|让).{0,24}(?:加上|添加|戴[个上一副]|穿[上件一]|换[个掉上件一]|变成|改一下|加个|微笑)/u.test(text)
    || /\b(?:change|replace|remove|keep|adjust)\b.{0,24}\b(?:its|the|background|colour|color|subject|original)\b/iu.test(text)) return "edit";
  return "optional";
}

function imageNumber(value: string): number {
  if (value === "两") return 2;
  if (/^\d+$/.test(value)) return Number(value);
  if (value.startsWith("十")) return 10 + "〇一二三四五六七八九".indexOf(value.slice(1));
  return "〇一二三四五六七八九".indexOf(value);
}

function requestedImages(text: string, count: number) {
  const only = /(?:只|仅)(?:需|要)?(?:改|修|用|修改|编辑|处理|保留|使用|参考)(?:一下)?(?:第(十[一二三四五六七八九]?|[一二三四五六七八九]|\d+)|最后一)张/u.exec(text);
  if (only && !/(?:第|最后一).{0,3}张|另[一两]张|[和与及、]/u.test(text.replace(only[0], ""))) {
    return { minimum: 1, onlyIndex: only[1] ? imageNumber(only[1]) : count };
  }
  const specified = /(?:这|那|前|上面|刚发的|刚才的|把|将|用)(十[一二三四五六七八九]?|[两二三四五六七八九]|\d+)张/u.exec(text)?.[1];
  return { minimum: specified ? Math.max(1, imageNumber(specified)) : 1 };
}

function sourceGroup(messages: readonly ChatMessage[], host?: HostImages): Sources {
  const users = messages.filter(m => m.role === "user" && m.visibility !== "internal" && !m.internal);
  // Legacy callers may supply an already composed request. Production captures
  // the canonical user attachments before prompt layering or caption fallback.
  if (!host) {
    while (users.length && /^<runtime_context>\n[\s\S]*\n<\/runtime_context>$/.test(textOf(users.at(-1)!))) users.pop();
  }
  const current = users.at(-1);
  const text = (host?.text ?? (current ? textOf(current) : "")).trim();
  if (current?.userImageScope && current.userImageScope !== host?.scope) {
    return { text, current: false, adjacent: false, images: [] };
  }
  const files = (paths: readonly { filePath?: string }[]) =>
    paths.map(({ filePath }) => () => filePath ? host?.readFile(filePath) : undefined);
  const imagesOf = (message: ChatMessage) => {
    const uploads = message.userAttachments?.filter(file => file.kind === "image");
    if (host && uploads?.length) return files(uploads);
    return Array.isArray(message.content) ? message.content.flatMap(part =>
      part.type === "image_url" && part.image_url.url.startsWith("data:image/") ? [() => part.image_url.url] : []) : [];
  };
  const images = host?.current.length ? files(host.current) : current ? imagesOf(current) : [];
  if (images.length) return { text, current: true, adjacent: true, images };

  // A WeChat upload is a separate user turn. Adjacent image-only messages
  // form one ordered batch even if there was an assistant acknowledgement.
  let nextUploadAt: number | undefined;
  let adjacent = false;
  for (let i = users.length - 2; i >= 0; --i) {
    const user = users[i];
    const group = imagesOf(user);
    if (!group.length) {
      if (images.length) break;
      continue;
    }
    if (user.userImageScope !== host?.scope) break;
    const onlyImages = isStandaloneUpload(textOf(user)) || user.imageBatchContinuation;
    if (images.length && (!onlyImages || !sameUploadBatch(user.at, nextUploadAt))) break;
    if (i === users.length - 2) adjacent = true;
    images.unshift(...group);
    if (!onlyImages || images.length > 16) break;
    nextUploadAt = user.at;
  }
  return { text, images, current: false, adjacent };
}

export function planUserImages(messages: readonly ChatMessage[], host?: HostImages): UserImageReferences {
  const { text, images, current, adjacent } = sourceGroup(messages, host);
  const mode = editIntent(text, adjacent);
  const allowed = mode === "edit" || (mode === "optional" && current);
  const count = allowed ? images.length : 0;
  return { mode, count, ...requestedImages(text, count), read: index => index >= 0 && index < count ? images[index]() : undefined };
}
