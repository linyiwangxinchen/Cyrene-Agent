// 角色头像映射：朋友圈评论与互动通知用这份小头像（用户提供的方形头像），
// task 委托面板的立绘头像是另一套资源（character-portraits.ts），两者用途不同。
// 静态 import 保证资源进打包产物；头像池之外的角色查不到，渲染层降级为无头像。
import fengjinUrl from "./avatars/风堇.webp";
import klyUrl from "./avatars/刻律德菈.webp";
import changyeyueUrl from "./avatars/长夜月.webp";
import xiadiUrl from "./avatars/遐蝶.webp";
import tibaoUrl from "./avatars/缇宝.webp";
import aglaiyaUrl from "./avatars/阿格莱雅.webp";
import baierUrl from "./avatars/白厄.webp";
import danhengUrl from "./avatars/丹恒.webp";
import hysUrl from "./avatars/海瑟音.webp";
import nakexiaUrl from "./avatars/那刻夏.webp";
import saifeierUrl from "./avatars/赛飞儿.webp";
import wandiUrl from "./avatars/万敌.webp";
import { resolveAsset } from "../../shared/renderer-base";

/** 昵称 → 头像 url */
const avatarByNickname: Readonly<Record<string, string>> = {
  "风堇": fengjinUrl,
  "刻律德菈": klyUrl,
  "长夜月": changyeyueUrl,
  "遐蝶": xiadiUrl,
  "缇宝": tibaoUrl,
  "阿格莱雅": aglaiyaUrl,
  "白厄": baierUrl,
  "丹恒": danhengUrl,
  "海瑟音": hysUrl,
  "那刻夏": nakexiaUrl,
  "赛飞儿": saifeierUrl,
  "万敌": wandiUrl,
  "昔涟": resolveAsset("avatars/cyrene-avatar.webp"),
};

/** 角色昵称查头像；池外角色返回 null */
export function getCharacterAvatar(nickname: string): string | null {
  return avatarByNickname[nickname] ?? null;
}
