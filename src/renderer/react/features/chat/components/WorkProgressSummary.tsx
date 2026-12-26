import { Activity } from "lucide-react";
import { useTranslation } from "../../../i18n";
import type { WorkProgress } from "../../../../../shared/work-progress";

interface Props {
  progress: WorkProgress;
  expanded: boolean;
  active: boolean;
}

export function WorkProgressSummary({ progress: p, expanded, active }: Props) {
  const { t } = useTranslation();
  const intervention = active || p.intervention === "stopped" ? p.intervention : undefined;
  const changed = p.changed > 0 && (expanded || !active);
  const checks = p.checks.filter(item => expanded || !active || item.state !== "passed");
  if (!expanded && !changed && !intervention && !checks.length && !p.uncertain) return null;
  return (
    <div className="cy-work-progress" role="group" aria-label={t("workProgress.summary")} title={t("workProgress.help")}>
      <span className="cy-work-progress__heading"><Activity size={15} aria-hidden="true" />{t("runDisplay.progress")}</span>
      {intervention && <strong role="status">{t("workProgress." + intervention)}</strong>}
      {expanded && <span>{t("workProgress.count", { rounds: p.rounds, calls: p.calls })}</span>}
      {changed && <span>{t("workProgress.changed", { prefix: p.overflow ? "≥ " : "", count: p.changed })}</span>}
      {expanded && p.readBack > 0 && <span>{t("workProgress.read", { count: p.readBack })}</span>}
      {checks.map(({kind,state}) => (
        <span key={kind} className="cy-work-progress__check" data-check={state}>
          {t("workProgress." + kind)} · {t("workProgress." + state)}
        </span>
      ))}
      {p.uncertain > 0 && <strong>{t("workProgress.unknown", { count: p.uncertain })}</strong>}
      {expanded && p.failures > 0 && <span>{t("workProgress.failedCount", { count: p.failures })}</span>}
      {expanded && p.skipped > 0 && <span>{t("workProgress.skipped", { count: p.skipped })}</span>}
      {expanded && p.corrections > 0 && !intervention && <span>{t("workProgress.corrections", { count: p.corrections })}</span>}
    </div>
  );
}
