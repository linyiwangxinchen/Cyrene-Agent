import { describe, expect, it, vi } from "vitest";
import { generateProactiveSelfie, selfieOpportunity, selfieSlot } from "./proactive-selfie";

const service = { enabled: true, model: "gpt-image-2.5-flare", baseUrl: "https://images.test/v1", apiKey: "separate" };

describe("selfie opportunity", () => {
  it("only opens in daytime slots", () => {
    expect(selfieSlot(8)).toBeUndefined();
    expect(selfieSlot(11)).toBe("morning");
    expect(selfieSlot(14)).toBeUndefined();
    expect(selfieSlot(16)).toBe("afternoon");
    expect(selfieSlot(20)).toBe("evening");
    expect(selfieSlot(23)).toBeUndefined();
  });

  it("uses one stable source per date and slot", () => {
    const opportunity = selfieOpportunity({ now: 1, localDate: "2026-11-22", localHour: 16, conversationId: "wx", location: "序页城", activity: "整理花束" });
    expect(opportunity).toMatchObject({ id: "selfie:2026-11-22:afternoon", source: "selfie", sourceEventId: "selfie:2026-11-22:afternoon",
      evidenceVersion: "afternoon", conversationId: "wx", replyBurden: "none" });
    expect(opportunity?.summary).toContain("序页城，整理花束");
    expect(selfieOpportunity({ now: 1, localDate: "2026-11-22", localHour: 3, conversationId: "wx" })).toBeUndefined();
  });
});

describe("generateProactiveSelfie", () => {
  it("sends only the scene, appearance and references to the independent image service", async () => {
    const image = { id: "img", toolCallId: "img", base64: "AA==", mime: "image/png" as const };
    const generate = vi.fn(async () => image);
    const save = vi.fn(async () => ({ filePath: "/x.png" }) as never);
    const saved = await generateProactiveSelfie({ image: service, scene: "在花园里", referencePaths: ["/missing/ref.png"],
      conversationId: "wx", store: { save }, generate });
    expect(saved).toMatchObject({ filePath: "/x.png" });
    expect(save).toHaveBeenCalledWith({ conversationId: "wx", image });
    expect(generate).toHaveBeenCalledWith({
      image: { ...service, quality: "medium" }, signal: expect.any(AbortSignal), references: [],
      prompt: expect.stringMatching(/精灵耳[\s\S]*在花园里/),
    });
  });

  it("does not use chat credentials when the image key is missing", async () => {
    const generate = vi.fn();
    const save = vi.fn();
    expect(await generateProactiveSelfie({ image: { ...service, apiKey: "" }, scene: "自拍",
      referencePaths: [], conversationId: "wx", store: { save }, generate })).toBeUndefined();
    expect(generate).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("rejects an oversized image description before calling the service", async () => {
    const generate = vi.fn();
    await expect(generateProactiveSelfie({ image: service, scene: "🪐".repeat(17000), referencePaths: [],
      conversationId: "c", store: { save: vi.fn() }, generate })).rejects.toThrow("过长");
    expect(generate).not.toHaveBeenCalled();
  });
});
