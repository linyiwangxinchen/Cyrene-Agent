// ReviewPanel — 气泡内的 Review 卡片。
//
// 默认折叠：圆角矩形头部（图标 + "N 个文件已更改" + 增删统计 + chevron）。
// 点击头部展开文件列表（kind 徽标 + 路径 + 增删统计），再点收起。
// 点击某个文件 → 调用 onOpenInspector(runId, fileIndex) 打开右侧纯 diff 面板。
// 展开态提供"恢复到运行前"按钮：两步确认（防误触），恢复结果内联展示。

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../../../i18n";
import type { MessageReview, ReviewFileChange, ReviewRestoreOutcome, ReviewSnapshot } from "../../../../../shared/review-types";
import reminderIconUrl from "../../../assets/status-moods/提醒.webp?url";
import { useWorkspaceFileMenu } from "./WorkspaceFileActions";
import "./ReviewPanel.css";

// 只存 i18n key（t() 不能出现在模块顶层常量里），展示文案在组件内求值。
const KIND_LABEL_KEYS: Record<ReviewFileChange["kind"], string> = {
  modified: "review.kindModified",
  created: "review.kindCreated",
  deleted: "review.kindDeleted",
  renamed: "review.kindRenamed",
  binary: "review.kindBinary",
  "large-text": "review.kindLargeText",
};

const KIND_CLASS: Record<ReviewFileChange["kind"], string> = {
  modified: "is-modified",
  created: "is-created",
  deleted: "is-deleted",
  renamed: "is-renamed",
  binary: "is-binary",
  "large-text": "is-large",
};

function splitPath(filePath: string): { dir: string; base: string } {
  const lastSlash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  if (lastSlash < 0) return { dir: "", base: filePath };
  return { dir: filePath.slice(0, lastSlash + 1), base: filePath.slice(lastSlash + 1) };
}

interface ReviewPanelProps {
  runId: string;
  conversationId?: string;
  onContinue?:(text:string)=>void;
  onOpenInspector?: (runId: string, fileIndex: number, filePath: string) => void;
}

export function ReviewPanel(props: ReviewPanelProps) {
  // 虚拟列表可能复用节点。切换会话或运行时不沿用旧合同、异步回执或恢复按钮状态。
  return <RunReview key={JSON.stringify([props.conversationId, props.runId])} {...props} />;
}

function RunReview({ runId, conversationId, onOpenInspector,onContinue }: ReviewPanelProps) {
  const { t } = useTranslation();
  const [review, setReview] = useState<MessageReview | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (attempt: number) => {
      if (cancelled || !window.review) return;
      try {
        const result = conversationId && window.review.getMessageReview
          ? await window.review.getMessageReview(runId, conversationId)
          : { snapshot: await window.review.get(runId) };
        if (cancelled) return;
        if (result) {
          setReview(result);
          return;
        }
      } catch {
        // 短暂断线与尚未结算的运行均可重读，空快照不重试。
      }
      if (!cancelled && attempt < 3) timer = setTimeout(() => void load(attempt + 1), 500);
    };
    void load(1);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [runId, conversationId]);

  const confirmDelivery = async () => {
    const delivery = review?.delivery;
    if (!review || !conversationId || !window.review || delivery?.status !== "pending" || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setFailed(false);
    try {
      const result = await window.review.confirmDelivery({
        conversationId, runId, contractId: delivery.contractId, expectedRevision: delivery.expectedRevision,
      }).catch(() => null);
      if (result?.ok) {
        setReview({ ...review, delivery: { status: "confirmed" } });
        return;
      }
      // 回执丢失时只查询最新状态，不自动重发验收。
      const current = await window.review.getMessageReview(runId, conversationId).catch(() => null);
      if (current) setReview(current);
      setFailed(current?.delivery?.status !== "confirmed");
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  if (!review) return null;
  const work=review.work;
  const labels:Record<string,string>={test:t("review.test"),full_test:t("review.fullTest"),build:t("review.build"),
    typecheck:t("review.types"),lint:t("review.lint"),passed:t("review.passed"),failed:t("review.failedCheck"),stale:t("review.stale")};
  const summary=(checks:Record<string,string>)=>Object.entries(checks).map(([key,value])=>
      (labels[key]??key)+" "+(labels[value]??t("review.unknownCheck"))).join(" · ")||t("review.notChecked");
  return (
    <>
      {!!review.snapshot?.files.length && (
        <FileReviewPanel runId={runId} snapshot={review.snapshot} onOpenInspector={onOpenInspector} />
      )}
      {work && conversationId && <div className="cy-review-delivery cy-work-summary">
        <span>{t("review.attempt",{count:work.attempt})} · {work.status==="completed"?t("review.ended"):t("review.stopped")}</span>
        {work.inspectionOnly && <strong>{t("review.inspectionOnly")}</strong>}
        <span>{summary(work.checks)}</span>
        {!!work.outstanding.length && <strong>{t("review.outstanding")} {work.outstanding.map(k=>labels[k]).join(" / ")}</strong>}
        {work.previous && <details><summary>{t("review.previous")}</summary>{summary(work.previous)}</details>}
        {onContinue && review.delivery?.status!=="confirmed" &&
          <button type="button" onClick={()=>onContinue(t("review.continueDraft"))}>{t("review.prepare")}</button>}
      </div>}
      {conversationId && (review.delivery || failed) && (
        <div className="cy-review-delivery" role="status">
          {review.delivery?.status === "confirmed" ? <span className="is-confirmed">{t("review.deliveryConfirmed")}</span> : (
            <>
              <span>{t(failed ? "review.deliveryFailed" : "review.deliveryPrompt")}</span>
              {review.delivery?.status === "pending" && (
                <button type="button" disabled={saving} onClick={() => void confirmDelivery()}>
                  {t(saving ? "review.deliverySaving" : "review.deliveryConfirm")}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}

function FileReviewPanel({ runId, snapshot, onOpenInspector }: ReviewPanelProps & { snapshot: ReviewSnapshot }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const { open, menu } = useWorkspaceFileMenu();

  // 恢复到运行前：两步确认（idle → confirm → 执行），结果内联展示
  const [restoreConfirming, setRestoreConfirming] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreOutcome, setRestoreOutcome] = useState<ReviewRestoreOutcome | null>(null);

  const handleRestoreClick = async (): Promise<void> => {
    if (restoring) return;
    if (!restoreConfirming) {
      setRestoreConfirming(true);
      return;
    }
    setRestoring(true);
    try {
      const result = await window.review?.restore(runId);
      setRestoreOutcome(result ?? {
        ok: false,
        restored: 0,
        skipped: [],
        failed: [],
        error: "review API 不可用",
      });
    } catch (err) {
      setRestoreOutcome({
        ok: false,
        restored: 0,
        skipped: [],
        failed: [],
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRestoring(false);
      setRestoreConfirming(false);
    }
  };

  const restoreSummary = useMemo(() => {
    if (!restoreOutcome) return null;
    if (restoreOutcome.error) return t("review.restoreFailed", { reason: restoreOutcome.error });
    if (restoreOutcome.failed.length === 0 && restoreOutcome.skipped.length === 0) {
      return t("review.restoreDone", { count: restoreOutcome.restored });
    }
    return t("review.restorePartial", {
      restored: restoreOutcome.restored,
      skipped: restoreOutcome.skipped.length,
      failed: restoreOutcome.failed.length,
    });
  }, [restoreOutcome, t]);

  const totalAdd = useMemo(
    () => snapshot.files.reduce((sum, f) => sum + f.additions, 0),
    [snapshot],
  );
  const totalDel = useMemo(
    () => snapshot.files.reduce((sum, f) => sum + f.deletions, 0),
    [snapshot],
  );

  return (
    <section className={`cy-review-panel${expanded ? " is-expanded" : ""}`} aria-label={t("review.panelAria")}>
      <button
        type="button"
        className="cy-review-panel__header"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <img className="cy-review-panel__icon" src={reminderIconUrl} alt="" aria-hidden="true" />
        <span className="cy-review-panel__title">
          {t("review.fileCount", { count: snapshot.files.length })}
        </span>
        <span className="cy-review-panel__stats">
          {totalAdd > 0 && <span className="is-add">+{totalAdd}</span>}
          {totalDel > 0 && <span className="is-remove">−{totalDel}</span>}
        </span>
        <svg className="cy-review-panel__chevron" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.75" />
        </svg>
      </button>
      {expanded && (
        <div className="cy-review-panel__list">
          {snapshot.files.map((file, index) => {
            const { dir, base } = splitPath(file.newPath);
            return (
              <button
                key={`${file.kind}:${file.oldPath}:${file.newPath}:${index}`}
                type="button"
                className="cy-review-panel__file-item"
                onClick={() => onOpenInspector?.(runId, index, file.newPath)}
                onContextMenu={event => open(event, file.newPath, file.kind === "deleted" || (!!file.before && !file.after))}
                aria-haspopup="menu"
                title={file.newPath}
              >
                <span className={`cy-review-panel__kind ${KIND_CLASS[file.kind]}`}>
                  {t(KIND_LABEL_KEYS[file.kind])}
                </span>
                <span className="cy-review-panel__file-path">
                  {dir && <span className="cy-review-panel__dir">{dir}</span>}
                  <span className="cy-review-panel__base">{base}</span>
                </span>
                <span className="cy-review-panel__file-stats">
                  {file.additions > 0 && <span className="is-add">+{file.additions}</span>}
                  {file.deletions > 0 && <span className="is-remove">−{file.deletions}</span>}
                </span>
                <svg className="cy-review-panel__arrow" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="m6 4 4 4-4 4" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.75" />
                </svg>
              </button>
            );
          })}
          {menu}
          {/* 恢复入口：两步确认，恢复后展示结果摘要 */}
          <div className="cy-review-panel__restore">
            {restoreSummary ? (
              <span className={`cy-review-panel__restore-summary${restoreOutcome?.ok === false ? " is-error" : ""}`}>
                {restoreSummary}
              </span>
            ) : (
              <button
                type="button"
                className={`cy-review-panel__restore-btn${restoreConfirming ? " is-confirming" : ""}`}
                onClick={() => void handleRestoreClick()}
                disabled={restoring}
              >
                {restoring
                  ? t("review.restoreRunning")
                  : restoreConfirming
                    ? t("review.restoreConfirm")
                    : t("review.restoreButton")}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
