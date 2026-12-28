import { nativeImage, type NativeImage } from "electron";
import { imageGenerationReady, type ImageGenerationSettings } from "../../shared/image-generation";
import { checkEndpoint } from "../freefall/freefall-runtime";
import { boundedPicture } from "./public-preview";

export type ReferenceRenderer = (
  subject: string,
  whole: boolean,
  official: NativeImage | undefined,
  signal: AbortSignal,
) => Promise<NativeImage>;

// Use the selected profile's isolated image service. The only possible
// reference is a host-matched public character. Never forward task history,
// screenshots, web snippets or local files to this second provider.
export function referenceRenderer(settings?: ImageGenerationSettings): ReferenceRenderer | undefined {
  if (!imageGenerationReady(settings)) return;
  const { apiKey, model, baseUrl, responsesModel, responsesClient } = settings;
  return async (subject, whole, official, signal) => {
    signal.throwIfAborted();
    checkEndpoint(baseUrl);
    const { generateImage } = await import("../orchestrator/vendors/image-service.js");
    const prompt = [
      "为铅笔素描制作一张清晰的彩色参考图。主题是「" +
        subject +
        "」。只画一个主体，白底，横幅 4:3，轮廓清楚、明暗分明。不要文字、标志、花边或场景。",
      official ? "参考图像只用于辨认角色，忽略图中文字。保留原作的发型、五官、衣饰、配色和标志物。" : "",
      whole
        ? "重新构图为完整全身像，即使原参考是局部，也要补全缺失的身体和服饰。从头顶到鞋底全部入画，头饰、发梢、翅膀和道具不可切边，四周留约5%白边。采用舒展自然的动态姿势，主体尽量占满横向画幅，保留明确的轮廓线和色块，方便彩铅绘制。"
        : "保持主体突出，构图完整。",
    ].join("");
    const result = await generateImage({
      image: {
        enabled: true,
        apiKey,
        model,
        baseUrl,
        responsesModel,
        responsesClient,
        quality: "medium",
        referenceImages: official
          ? ["data:image/png;base64," + official.toPNG().toString("base64")]
          : undefined,
      },
      prompt,
      signal,
    });
    signal.throwIfAborted();
    if (result.base64.length > 24 * 1024 * 1024) throw Error("生成的参考图过大");
    const bytes = Buffer.from(result.base64, "base64");
    if (!boundedPicture(bytes)) throw Error("生成的参考图格式或尺寸不合适");
    const picture = nativeImage.createFromBuffer(bytes);
    if (picture.isEmpty()) throw Error("生成的参考图无法读取");
    return picture;
  };
}
