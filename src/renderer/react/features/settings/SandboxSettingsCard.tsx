import { useEffect, useRef, useState } from "react";
import { Alert, Button } from "antd";
import type { SandboxStatus } from "../../../../shared/sandbox-status";
import { Card } from "../../components/ui/Card";
import { useTranslation } from "../../i18n";
import { SandboxRuntimeDirectories } from "./SandboxRuntimeDirectories";
import { WorktreeSandboxSettingsCard } from "./WorktreeSandboxSettingsCard";

interface SandboxSettingsApi {
  getSandboxStatus(): Promise<SandboxStatus>;
  repairSandbox(): Promise<SandboxStatus>;
}

function sandboxApi(): SandboxSettingsApi | undefined {
  const settings = window.settings as Partial<SandboxSettingsApi> | undefined;
  if (typeof settings?.getSandboxStatus !== "function" || typeof settings.repairSandbox !== "function") return;
  return { getSandboxStatus: () => settings.getSandboxStatus!(), repairSandbox: () => settings.repairSandbox!() };
}

export function SandboxSettingsCard() {
  return <><SrtSandboxSettingsCard /><WorktreeSandboxSettingsCard /></>;
}

function SrtSandboxSettingsCard() {
  const { t } = useTranslation();
  const [api] = useState(sandboxApi);
  const [status, setStatus] = useState<SandboxStatus>();
  const [pending, setPending] = useState<"check" | "repair" | null>(null);
  const [requestError, setRequestError] = useState<"check" | "repair" | null>(null);
  const pendingRef = useRef(false);
  const mounted = useRef(false);

  async function perform(action: "check" | "repair") {
    if (!api || pendingRef.current) return;
    pendingRef.current = true;
    setPending(action);
    setRequestError(null);
    try {
      const next = await (action === "check" ? api.getSandboxStatus() : api.repairSandbox());
      if (mounted.current) setStatus(next);
    } catch {
      if (mounted.current) setRequestError(action);
    } finally {
      pendingRef.current = false;
      if (mounted.current) setPending(null);
    }
  }

  useEffect(() => {
    mounted.current = true;
    void perform("check");
    return () => { mounted.current = false; };
  }, [api]);

  if (!api || status?.state === "unsupported") return null;
  const alertType = pending ? "info" : requestError || status?.state === "failed" ? "error"
    : status?.state === "ready" ? "success"
      : status?.state === "repair_required" || status?.state === "disabled" ? "warning" : "info";

  return <Card style={{ marginTop: 16 }}>
    <div className="cy-settings-row">
      <div className="cy-settings-row__copy">
        <strong data-settings-search-id="settingsPage.tools.sandbox.title">{t("settingsPage.tools.sandbox.title")}</strong>
        <span>{t("settingsPage.tools.sandbox.description")}</span>
      </div>
      <div className="cy-settings-row__control cy-settings-button-group">
        <Button loading={pending === "check"} disabled={pending !== null} onClick={() => void perform("check")}>{t("settingsPage.tools.sandbox.check")}</Button>
        <Button loading={pending === "repair"} disabled={pending !== null || status?.state === "disabled"}
          onClick={() => void perform("repair")}>{t("settingsPage.tools.sandbox.repair")}</Button>
      </div>
    </div>
    <Alert type={alertType} showIcon role="status" style={{ margin: "0 16px 16px" }}
      title={t(requestError ? `settingsPage.tools.sandbox.${requestError}Failed`
        : pending === "repair" ? "settingsPage.tools.sandbox.repairing"
          : pending === "check" ? "settingsPage.tools.sandbox.checking"
          : status ? `settingsPage.tools.sandbox.states.${status.state}` : "settingsPage.tools.sandbox.checking")}
      description={!requestError && status?.code && pending === null
        ? t(`settingsPage.tools.sandbox.diagnostics.${status.code}`) : undefined} />
    <SandboxRuntimeDirectories onChanged={() => void perform("check")} />
  </Card>;
}
