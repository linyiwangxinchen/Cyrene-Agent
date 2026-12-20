import type { AmphoreusStory, StoryTask } from "../../shared/amphoreus-story";

export const noStorySpoilers = /(?:别|不要|不想|不许|不能|不用|避免|无|禁止|不)(?:给我|再|被|提前|任何|有){0,3}剧透|无雷|no spoilers?/iu;

const compact = (value: string) => value.normalize("NFKC").replace(/[\s\p{P}•·]/gu, "");
const refersToReading = /共读|(?:这|那|当前|刚才)(?:一|个)?(?:篇|章|节|段剧情|段故事|任务)|(?:我们|刚才|上次)?读到哪|^(?:那|我们|你)?(?:接着|继续)(?:读|讲)(?:吧|下去|给我听|嘛|啊)*[。！？?]*$/u;
const ending = /(?:翁法罗斯|铁墓|黄金裔|逐火之旅).{0,16}(?:结局|战后|打完|如今|现在|复活|重生|还在|实体)|(?:后来|战后|如今|现在|复活|重生).{0,12}(?:翁法罗斯|黄金裔)|翁法罗斯后来怎么样/u;
const boundary = "按本篇进度谈，区分角色当时的猜测、可选分支与已经发生的事。没有明确视角依据的部分按故事讲，不补写为自己的亲历或今日行程。";
const storyQuestion = /翁法罗斯|开拓任务|主线|剧情|任务|逐火|哪一篇|讲讲|说说|发生|当时|怎么|为何|为什么|是谁|哪里|哪儿|还记得|后来/u;

function render(task: StoryTask, focus: boolean, titleOnly: boolean): string {
  const label = focus ? "共读" : "剧情";
  const reference = task.lines.map(([start, end]) => start === end ? start : `${start}–${end}`).join("、");
  const heading = `【翁法罗斯 · ${label}】${task.title}（原文第 ${task.page} 页，行 ${reference}）`;
  if (titleOnly) return heading + "\n只确认篇名，不透露情节和后续。";
  return [heading, task.summary, boundary].join("\n");
}

/** A bookmark is not consent to discuss it. Only a deliberately shared page can resolve “这一篇”. */
export function selectStoryContext(story: AmphoreusStory, question: string, hasEpisode = false): string {
  if (!question || /(?:别|不要|不想|不用|不许|停止|先不).{0,6}(?:聊|讲|提|说|读|回忆)|换个话题|代码|编译|会议|同事|文件|论文|小说|续写|改写|假如|假设/u.test(question)) return "";
  const titleOnly = noStorySpoilers.test(question) || /读到哪|哪一篇了/u.test(question);
  const text = compact(question);
  const tasks = story.chapters.flatMap(chapter => chapter.tasks);
  const named = tasks.find(task => text.includes(compact(task.title)));
  if (named && (!hasEpisode || titleOnly || /篇|任务|剧情|梳理|概括|总结/u.test(question))) {
    return render(named, false, titleOnly);
  }
  const chapter = story.chapters.find(item => text.includes(compact(item.title))
    || (storyQuestion.test(question) && question.match(/\b3\.[0-7]\b/u)?.[0] === item.version));
  if (chapter && !named) {
    const ordinal = question.match(/第\s*(\d+|[一二三四五六七八九十])\s*(?:篇|节|个任务)/u);
    if (ordinal) {
      const number = Number(ordinal[1]) || "一二三四五六七八九十".indexOf(ordinal[1]) + 1;
      const task = chapter.tasks[number - 1];
      return task ? render(task, false, titleOnly) : "";
    }
    if (titleOnly) return `【翁法罗斯 · ${chapter.version} ${chapter.title}】只确认章名，不提前讲情节。`;
    if (!hasEpisode && /梳理|概括|讲了什么|主要内容|顺序|哪些任务|剧情|主线/u.test(question)) {
      const tasks = chapter.tasks;
      const index = tasks.map(item => item.title).join("、");
      const outline = [tasks[0].summary, ...(tasks.length > 1 ? [tasks[tasks.length - 1].summary] : []), boundary].join("\n");
      return `【翁法罗斯 · ${chapter.version} ${chapter.title}】\n${index}\n${outline}`;
    }
  }
  if (!titleOnly && !chapter && ending.test(question)) {
    return [
      "【翁法罗斯 · 尾声】《银辇啊，挽别那人间史诗》206–225 行和《如我所书》14–28 行。",
      "车厢里的相聚属于书的尾声。权杖衰亡，翁法罗斯的种子保存在书中。昔涟留在过去的留言是单向的。",
      "保留对未来的期待。不能据此声称众人已经实体复活、在城邦照常生活，或把这次对话当成留言实时得到了回应。",
    ].join("\n");
  }
  if (story.focusPage && refersToReading.test(question) && !named && !chapter) {
    const task = tasks.find(item => item.page === story.focusPage);
    if (task) return render(task, true, titleOnly);
  }
  if (hasEpisode || titleOnly || !storyQuestion.test(question)) return "";
  // Shared names are ambiguous. Require a unique specific name or a unique best conjunction.
  const ranked = tasks.map(task => {
    const tags = task.tags.filter(tag => tag.length >= 2 && text.includes(compact(tag)));
    return { task, count: tags.length, specific: tags.some(tag => tag.length >= 4) };
  }).sort((a, b) => b.count - a.count);
  const best = ranked[0];
  if (!best || (!best.specific && best.count < 2) || ranked[1]?.count === best.count) return "";
  return render(best.task, false, false);
}
