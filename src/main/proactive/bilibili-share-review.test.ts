import { expect, it } from "vitest";
import { bilibiliEvidencePrompt, videoDraftIssue } from "./bilibili-share";

it("keeps her original reaction distinct from a video description even in migrated records", () => {
  const reaction = "我都替那盆花着急了，快把水壶放下呀。";
  const video = { bvid:"BV1ab411x7YZ",title:"养花日常",summary:"这盆花的土，摸起来还是湿的。",reaction,reason:reaction,say:reaction };
  expect(videoDraftIssue(reaction, video)).toBeUndefined();
  expect(videoDraftIssue("前半段讲浇水，后半段分析盆土湿度，最后给出了三个养护建议。",video)).toBeTruthy();
  expect(bilibiliEvidencePrompt(video,"plan")).toContain(reaction);
});
