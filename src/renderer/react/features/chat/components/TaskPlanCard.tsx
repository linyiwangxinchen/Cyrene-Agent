import { ArrowRight, Check, Circle, ListChecks, X } from "lucide-react";
import { useTranslation } from "../../../i18n";
import type { TaskPlanPresentation } from "./run-presentation";
import "./RunExperience.css";

type TaskPlanStepStatus = NonNullable<TaskPlanPresentation["steps"][number]["status"]>;

// 只存 i18n key（t() 不能出现在模块顶层常量里），展示文案在组件内求值。
const STATUS_LABEL_KEYS: Record<TaskPlanStepStatus, string> = {
  pending: "taskPlan.statusPending",
  running: "taskPlan.statusRunning",
  completed: "taskPlan.statusCompleted",
  failed: "taskPlan.statusFailed",
};

export function TaskPlanCard({ plan }: { plan: TaskPlanPresentation }) {
  const { t } = useTranslation();
  const done = plan.steps.filter(step => step.status === "completed").length;
  return (
    <section className="cy-task-plan-card" aria-label={t("taskPlan.panelAria")}>
      <header>
        <ListChecks size={17} aria-hidden="true" />
        <strong>{plan.title || t("taskPlan.title")}</strong>
        <span>{t("runDisplay.steps", { done, total: plan.steps.length })}</span>
      </header>
      <ol>
        {plan.steps.map((step) => {
          const status = step.status ?? "pending";
          const Marker = status === "completed" ? Check : status === "running" ? ArrowRight : status === "failed" ? X : Circle;
          return (
            <li key={step.id} className={`is-${status}`}>
              <Marker className="cy-task-plan-card__marker" size={status === "pending" ? 12 : 16} aria-hidden="true" />
              <span>{step.title}</span>
              <small>{t(STATUS_LABEL_KEYS[status])}</small>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
