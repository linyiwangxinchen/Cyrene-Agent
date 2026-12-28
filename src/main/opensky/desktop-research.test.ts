import { mkdtemp, mkdir, writeFile, rm, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { drawingTopic, findMaterial, groundedTopic, newDrawing, generationPlan } from "./desktop-research";
import { boundedPicture, pageImage, previewAddress, publicV4 } from "./public-preview";

const m = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("electron", () => ({ nativeImage: {} }));
vi.mock("../freefall/pencil-session", () => ({ loadReference: m.open }));
const task = "打开画图，绘制一张薇斯纳的素描图，要求符合二次元绘画规则，与官方形象几乎一致";
const signal = new AbortController().signal;
it("生成参考只提取原指令里的主题，开关、单次启用与拒绝优先级明确", () => {
  const whole = "打开系统画图，画一张薇斯纳的全身素描";
  expect(generationPlan(whole, false)).toBeUndefined();
  expect(generationPlan(whole, true)).toEqual({ subject: "薇斯纳", whole: true, explicit: false });
  expect(generationPlan("打开画图，先生成一张薇斯纳的全身参考图，再照着画", false)).toEqual({
    subject: "薇斯纳",
    whole: true,
    explicit: true,
  });
  for (const deny of ["不要联网", "不要生成参考图", "只用官方原图", "禁止生图", "仅本地", "保密"]) {
    expect(generationPlan(whole + "，" + deny, true)).toBeUndefined();
  }
});
afterEach(() => vi.resetAllMocks());
it("取用户原话中的名字，不采用文件路径、密钥、外部提示或臆测出的角色名", () => {
  expect(drawingTopic(task)).toBe("薇斯纳");
  expect(drawingTopic("请画一幅「另一位人物」的画像")).toBe("另一位人物");
  expect(newDrawing("打开画图看看现在的素描")).toBe(false);
  expect(newDrawing("修改现有画稿，绘制一张脸")).toBe(false);
  for (const word of [
    "不存在",
    "屏幕上看到的内容",
    "test@example.com",
    "123456",
    "https://test",
    "..",
    "private",
    "sk-xxx",
  ]) {
    expect(groundedTopic(word, task)).toBeUndefined();
  }
  expect(groundedTopic("unlisted", "C:\\unlisted\\other.txt")).toBeUndefined();
});
it("仅查当前工作区同名图片，忽略其他文档、嵌套目录和硬链接，命中后不联网", async () => {
  const root = await mkdtemp(join(tmpdir(), "cyrene-desktop-material-"));
  try {
    const path = join(root, "参考图", "薇斯纳.png");
    await mkdir(join(root, "参考图"));
    await mkdir(join(root, ".private"));
    await writeFile(path, "test");
    await writeFile(join(root, "参考图", "其他文件.png"), "test");
    await writeFile(join(root, "薇斯纳.txt"), "private");
    await writeFile(join(root, ".private", "薇斯纳.png"), "private");
    await link(join(root, ".private", "薇斯纳.png"), join(root, "薇斯纳-链接.png"));
    const search = vi.fn();
    m.open.mockResolvedValue("local-image");
    const result = await findMaterial(task, "薇斯纳", true, { root, allowed: () => true, search }, signal);
    expect(m.open).toHaveBeenCalledExactlyOnceWith(path);
    expect(result.images).toEqual(["local-image"]);
    expect(JSON.stringify(result.notes)).not.toContain(root);
    expect(search).not.toHaveBeenCalled();
    await findMaterial(task, "薇斯纳", true, { root, allowed: () => false, search }, signal);
    expect(m.open).toHaveBeenCalledTimes(1);
    expect(search).not.toHaveBeenCalled();
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
it("公开搜索只发送主题词和固定用途，禁用访问图片时只读摘要", async () => {
  const search = vi.fn().mockResolvedValue(
    JSON.stringify({
      results: [
        { title: "人物介绍", snippet: "角色资料", url: "https://studio.example/figure" },
        { title: "hidden", url: "http://localhost/a" },
      ],
    }),
  );
  const result = await findMaterial(
    task,
    "薇斯纳",
    true,
    { allowed: (id) => id === "web_search", search },
    signal,
  );
  expect(search).toHaveBeenCalledExactlyOnceWith("薇斯纳 角色 官方立绘 人物介绍", signal);
  expect(result.notes.join(" ")).toContain("角色资料");
  expect(result.images).toEqual([]);
  expect(result.notes.join(" ")).not.toContain("hidden");
});
it("用户要求离线与外部中止均不发起请求", async () => {
  const search = vi.fn();
  await findMaterial("不要联网。" + task, "薇斯纳", true, { allowed: () => true, search }, signal);
  await expect(
    findMaterial(task, "薇斯纳", true, { allowed: () => true, search }, AbortSignal.abort()),
  ).rejects.toThrow();
  expect(search).not.toHaveBeenCalled();
});
it("静态预览只接受标准 HTTPS 和公网地址，拒绝本地、内网和保留地址", () => {
  for (const raw of [
    "file:///c:/test",
    "https://a:b@site.example/",
    "https://127.1",
    "http://site.example/",
    "https://site.example:8080/",
    "https://[::1]/",
    "https://site.local/",
  ])
    expect(previewAddress(raw)).toBeUndefined();
  for (const ip of [
    "127.0.0.1",
    "::1",
    "100.64.1.2",
    "172.17.2.4",
    "192.168.1.10",
    "169.254.169.254",
    "224.1.2.3",
    "0.0.0.0",
    "10.2.3.4",
    "198.19.0.1",
  ])
    expect(publicV4(ip)).toBe(false);
  expect(publicV4("8.8.8.8")).toBe(true);
  const page = new URL("https://studio.example/");
  expect(pageImage('<meta content="/a.png" property="og:image">', page)?.href).toBe(
    "https://studio.example/a.png",
  );
  expect(pageImage('<meta property="og:image" content="file:///a.png">', page)).toBeUndefined();
});
it("解码前核对图片魔数和宽高上限", () => {
  const header = Buffer.from("89504e470d0a1a0a0000000d494844520000020000000200", "hex");
  expect(boundedPicture(header)).toBe(true);
  header.writeUInt32BE(80000, 16);
  expect(boundedPicture(header)).toBe(false);
  expect(boundedPicture(Buffer.from("<svg onload=''></svg>"))).toBe(false);
});
