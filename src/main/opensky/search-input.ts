import type { Input } from "./agent";
import type { Frame, Plan } from "../freefall/freefall-client";
import { imagePoint } from "./coordinates";
import { sameTarget } from "./action-view";
import { terminals } from "./vendor/cost";
import { groundedTopic } from "./desktop-research";

export type QueryEvidence = { text: string; box: NonNullable<Plan["searchBox"]>; id: string };

const privateText =
  /隐私|密码|验证码|密钥|身份证|账户|账号|银行卡|令牌|口令|私密|password|token|credential|secret|api[ _-]?key|sk-|\d{6}|[a-z0-9]{24}/i;

function restricted(task: string) {
  return (
    /(?:禁止|不要|不能|不许|不准|不想|不可|别|避免|无需|只在|仅在|不用|不允许|不要再|勿|不得).{0,12}(?:搜|查|网络|网上|上网|联网|浏览器|打开|外网)|离线|本地|站内|历史记录|收藏夹|书签|内网|隐身|无痕|保密|谷歌|百度|火狐|取消搜索|(?:不要|禁止|别|不得|勿).{0,8}(?:发给|传给|对外|公开)|\b(?:edge|chrome|firefox|google|baidu|private|offline|never|without|don't|do not)\b/i.test(
      task,
    ) ||
    privateText.test(task) ||
    /无网|断网|私有|私聊|机密|内部|私人|邮箱|电话|住址|保留在|屏幕上|剪贴板|聊天记录|不要.{0,12}(?:打扰|切换)|后台|[\\/@]|https?:|clipboard|confidential|background only|no (?:internet|search)/i.test(
      task,
    )
  );
}

// A proposal can select a public phrase in the actual task. Neither retrieved
// text, a previous conversation, nor a generated desktop subtask is a source.
export function helpQuery(original: string, topic: string) {
  const task = original.normalize("NFKC");
  if (restricted(task)) return;
  const term = groundedTopic(topic, task);
  if (!term || !task.includes(term) || /(?:打开|请帮|我的|帮我|[._-](?:exe|txt|docx?|pdf|xlsx?))/.test(term))
    return;
  return term;
}

export function browserQuery(original: string) {
  const task = original.normalize("NFKC");
  if (restricted(task)) return;
  const terms = Array.from(
    task.matchAll(
      /(?:搜索|搜一下|查找|检索|搜一搜|\bsearch(?: for)?)\s*(?:["“「『]([^"”」』\r\n]+)["”」』]|([\p{L}\p{N} ·_-]{2,40})(?=[,。!?;、\r\n]|$))/giu,
    ),
  );
  if (
    terms.length !== 1 ||
    (terms[0][2] && /然后|接着|并且|再帮|再搜|并打开|\b(?:then|and)\b/i.test(terms[0][2]))
  )
    return;
  const prefix = task.slice(0, terms[0].index);
  if (
    !/(?:浏览器|网上|上网|互联网|必应|\b(?:browser|web|bing)\b)(?:[上里中,\s、]|然后|帮我|再|并|\bto\b|\band\b)*$/i.test(
      prefix,
    )
  )
    return;
  const query = (terms[0][1] || terms[0][2]).trim();
  return groundedTopic(query, task);
}

// The task, not a model-generated subtask, must already contain the literal
// query. Never turn private screen text, a URL or a key chord into a search.
export function searchTerm(original: string, step: Input, app: string) {
  const text = step.sky?.text;
  if (
    !text ||
    step.risk !== "none" ||
    step.sky?.effect !== "none" ||
    step.sky.action !== "type" ||
    step.sky.field ||
    step.line !== "type " + JSON.stringify(text) ||
    terminals.test(app) ||
    !original.includes(text) ||
    !/搜索|查找|检索|搜一下|搜一搜|搜寻|查询|検索|\b(?:search|lookup|find)\b/i.test(original) ||
    /(?:不要|禁止|别|不可|不能|无需|不用).{0,8}(?:搜|查找|检索|查询)|\b(?:don't|do not|never)\s+(?:search|find)/i.test(
      original,
    ) ||
    privateText.test(original.normalize("NFKC")) ||
    !/^[\p{L}\p{N}][\p{L}\p{N} +_-]{1,95}$/u.test(text.normalize("NFKC")) ||
    text.trim() !== text
  )
    return;
  return text;
}

export function searchStillVisible(a: Frame, b: Frame, box: QueryEvidence["box"], id: string) {
  if (!a.region || !a.windows?.some((w) => w.id === id && w.display === a.display) || !a.screens?.length)
    return false;
  const [left, top, width, height] = a.region;
  const [x, y, right, bottom] = box;
  if (x < left || y < top || right > left + width || bottom > top + height || x >= right || y >= bottom)
    return false;
  const point = imagePoint(a, [(x + right) / 2, (y + bottom) / 2]);
  if (!point) return false;
  const [cx, cy] = point;
  // This virtual point is only for comparison. Keyboard delivery still
  // depends on the native focused-field and value checks at commit.
  return sameTarget(a, b, { line: "click " + cx + " " + cy, label: "", risk: "none" }, id, true);
}
