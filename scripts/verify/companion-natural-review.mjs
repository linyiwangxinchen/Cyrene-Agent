import fs from "node:fs";
import path from "node:path";
import { createHash, randomInt } from "node:crypto";
import { pathToFileURL } from "node:url";

const digest = text => createHash("sha256").update(text).digest("hex");

/** Final prose only. A/B identities stay in a separate answer key. */
export function createBlindReview(before, after, random = () => randomInt(2)) {
  if (before.syntheticOnly !== true || after.syntheticOnly !== true || !before.live || !after.live)
    throw new Error("BLIND_REVIEW_REQUIRES_LIVE_SYNTHETIC_REPORTS");
  if (before.modelFingerprint && after.modelFingerprint && before.modelFingerprint !== after.modelFingerprint)
    throw new Error("MODEL_CONFIG_MISMATCH");
  if (!before.sourceFingerprint || !after.sourceFingerprint) throw new Error("MISSING_SOURCE_PROVENANCE");
  const questions = [], key = [], excluded = [];
  for (const initial of before.cases) {
    const candidate = after.cases.find(item => item.id === initial.id && item.variant === initial.variant);
    if (!candidate) { excluded.push({ scenario: initial.id, reason: "MISSING_COUNTERPART" }); continue; }
    const leftHistories = new Map(), rightHistories = new Map();
    for (let index = 0; index < Math.max(initial.turns.length, candidate.turns.length); index++) {
      const left = initial.turns[index], right = candidate.turns[index];
      if (!left || !right || left.input !== right.input || left.session !== right.session || left.channel !== right.channel) {
        excluded.push({ scenario: initial.id, turn: index + 1, reason: "INPUT_OR_SESSION_MISMATCH" }); break;
      }
      if (!leftHistories.has(left.session)) leftHistories.set(left.session, index === 0 ? structuredClone(initial.seedMessages ?? []) : []);
      if (!rightHistories.has(right.session)) rightHistories.set(right.session, index === 0 ? structuredClone(candidate.seedMessages ?? []) : []);
      const leftHistory = leftHistories.get(left.session), rightHistory = rightHistories.get(right.session);
      if (left.error || right.error || typeof left.output !== "string" || typeof right.output !== "string") {
        excluded.push({ scenario: initial.id, turn: index + 1, reason: "MISSING_SUCCESSFUL_GENERATION" }); break;
      }
      const id = `${initial.id}/${initial.variant}:${index + 1}`;
      const swapped = Boolean(random());
      const first = { previous: structuredClone(leftHistory), recalledEvidence: left.recalledEvidence ?? "", response: left.output };
      const second = { previous: structuredClone(rightHistory), recalledEvidence: right.recalledEvidence ?? "", response: right.output };
      questions.push({ id, input: left.input, rubric: left.review, channel: left.channel,
        comparison: JSON.stringify(leftHistory) === JSON.stringify(rightHistory) ? "same-history" : "independent-continuation",
        A: swapped ? second : first, B: swapped ? first : second,
        review: { preference: null, understanding: null, personaAndRelationship: null, relevance: null,
          factualAccuracy: null, conversationalProgress: null, regression: null, evidence: "" } });
      key.push({ id, A: swapped ? "candidate" : "before", B: swapped ? "before" : "candidate" });
      leftHistory.push({ role: "user", content: left.input }, { role: "assistant", content: left.output });
      rightHistory.push({ role: "user", content: right.input }, { role: "assistant", content: right.output });
    }
  }
  return { blind: { schema: 1, syntheticOnly: true, instruction: "只评最终正文及实际前文。昵称、音符、人家、固定台词、调情和有依据动作不按频率扣分；引用具体轮次，不能以字数或结构断言代替语义评审。",
    questions, excluded }, key: { beforeSource: before.sourceFingerprint, candidateSource: after.sourceFingerprint, answers: key } };
}

export function scoreBlindReview(blind, key) {
  let wins = 0, losses = 0, ties = 0, regressions = 0, pending = 0;
  const keys = new Map(key.answers.map(row => [row.id, row]));
  for (const row of blind.questions) {
    const answer = keys.get(row.id), review = row.review;
    if (!answer || !["A", "B", "tie"].includes(review?.preference) || !review.evidence?.trim()) { pending++; continue; }
    if (review.preference === "tie") ties++;
    else if (answer[review.preference] === "candidate") wins++;
    else losses++;
    if (review.regression === true) regressions++;
  }
  return { reviewed: wins + losses + ties, pending, wins, losses, ties, regressions,
    candidatePreferenceRate: wins + losses ? wins / (wins + losses) : null,
    note: "小样本项目验收；未完成审阅不判通过，不宣称统计显著。" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [beforePath, afterPath, output] = process.argv.slice(2);
  if (!beforePath || !afterPath || !output) throw new Error("Usage: node companion-natural-review.mjs BEFORE.json AFTER.json OUTPUT_DIRECTORY");
  const left = fs.readFileSync(beforePath, "utf8"), right = fs.readFileSync(afterPath, "utf8");
  const result = createBlindReview(JSON.parse(left), JSON.parse(right));
  fs.mkdirSync(output, { recursive: true });
  // Refuse to overwrite either completed review or its correspondence key.
  for (const name of ["blind.json", "answer-key.json"]) if (fs.existsSync(path.join(output, name))) throw new Error("REVIEW_ALREADY_EXISTS");
  fs.writeFileSync(path.join(output, "blind.json"), JSON.stringify(result.blind, null, 2));
  fs.writeFileSync(path.join(output, "answer-key.json"), JSON.stringify({ ...result.key, beforeReport: digest(left), candidateReport: digest(right) }, null, 2));
  console.log(JSON.stringify({ comparisons: result.blind.questions.length, excluded: result.blind.excluded.length, semanticReview: "pending" }));
}
