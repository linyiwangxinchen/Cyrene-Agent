import { useEffect, useRef, useState } from "react";
import { Alert, Button } from "antd";
import type { WorktreeSandboxStatus } from "../../../../shared/sandbox-status";
import { Card } from "../../components/ui/Card";
import { useTranslation } from "../../i18n";

export function WorktreeSandboxSettingsCard() {
  const { t } = useTranslation();
  const [check] = useState(() => window.settings?.getWorktreeSandboxStatus);
  const [status, setStatus] = useState<WorktreeSandboxStatus>();
  const [pending, setPending] = useState(false);
  const active = useRef(false), mounted = useRef(false);
  const label = (key: string) => t(`settingsPage.tools.sandbox.worktree.${key}`);
  async function inspect() {
    if (!check || active.current) return;
    active.current = true; setPending(true);
    try { const result = await check(); if (mounted.current) setStatus(result); }
    catch { if (mounted.current) setStatus({ state: "failed", code: "probe_failed" }); }
    finally { active.current = false; if (mounted.current) setPending(false); }
  }
  useEffect(() => { mounted.current = true; void inspect(); return () => { mounted.current = false; }; }, [check]);
  if (!check) return null;
  return <Card style={{ marginTop: 16 }}>
    <div className="cy-settings-row">
      <div className="cy-settings-row__copy">
        <strong data-settings-search-id="settingsPage.tools.sandbox.worktree.title">{label("title")}</strong>
        <span>{label("description")}</span>
      </div>
      <div className="cy-settings-row__control"><Button loading={pending} disabled={pending} onClick={() => void inspect()}>{label("check")}</Button></div>
    </div>
    <Alert role="status" data-testid="worktree-sandbox-status" showIcon style={{ margin: "0 16px 16px" }}
      type={pending || !status ? "info" : status.state === "available" ? "success" : status.state === "unsupported" ? "warning" : "error"}
      title={label(pending || !status ? "checking" : `states.${status.state}`)}
      description={!pending && status?.code ? label(`diagnostics.${status.code}`) : !pending && status?.state === "available" ? label("availableDetail") : undefined} />
  </Card>;
}
