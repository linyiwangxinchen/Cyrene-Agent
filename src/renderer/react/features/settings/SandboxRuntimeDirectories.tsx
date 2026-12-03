import { useEffect, useRef, useState } from "react";
import { Alert, Button } from "antd";
import type { SandboxRuntimeDirectory, SandboxRuntimeDirectoryError } from "../../../../shared/sandbox-status";
import { useTranslation } from "../../i18n";

export function SandboxRuntimeDirectories({ onChanged }: { onChanged?: () => void }) {
  const { t } = useTranslation();
  const settings = window.settings;
  const [directories, setDirectories] = useState<SandboxRuntimeDirectory[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<SandboxRuntimeDirectoryError | "load_failed" | "settings_unreadable">();
  const [unreadable, setUnreadable] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(false);
  const supported = typeof settings?.listSandboxRuntimeDirectories === "function"
    && typeof settings?.addSandboxRuntimeDirectory === "function" && typeof settings?.removeSandboxRuntimeDirectory === "function";
  const label = (name: string) => t(`settingsPage.tools.sandbox.runtime.${name}`);
  useEffect(() => {
    mounted.current = true;
    if (supported) { busy.current = true; setPending(true); }
    if (supported) void settings!.listSandboxRuntimeDirectories!().then(result => {
      if (mounted.current) { setDirectories(result.directories); setUnreadable(Boolean(result.loadError)); setError(result.loadError); }
    }).catch(() => { if (mounted.current) setError("load_failed"); })
      .finally(() => { busy.current = false; if (mounted.current) setPending(false); });
    return () => { mounted.current = false; };
  }, [settings, supported]);
  async function change(id?: string) {
    if (!supported || busy.current || unreadable) return;
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      const result = id ? await settings!.removeSandboxRuntimeDirectory!(id) : await settings!.addSandboxRuntimeDirectory!();
      if (mounted.current) {
        setDirectories(result.directories);
        setUnreadable(Boolean(result.loadError));
        if (result.loadError) setError(result.loadError);
        else if (!result.ok && result.code !== "cancelled") setError(result.code);
        if (result.ok) onChanged?.();
      }
    } catch { if (mounted.current) setError("save_failed"); }
    finally { busy.current = false; if (mounted.current) setPending(false); }
  }
  if (!supported) return null;
  return <div style={{ margin: "0 16px 16px" }}>
    <div className="cy-settings-row" style={{ padding: 0 }}>
      <div className="cy-settings-row__copy"><strong>{label("title")}</strong><span>{label("description")}</span></div>
      <Button disabled={pending || unreadable} loading={pending} onClick={() => void change()}>{label("add")}</Button>
    </div>
    {error && <Alert type="error" showIcon role="alert" title={label(`errors.${error}`)} style={{ marginTop: 12 }} />}
    {directories.length === 0 ? (!unreadable && <p>{label("empty")}</p>) : <ul style={{ listStyle: "none", padding: 0 }}>
      {directories.map(directory => <li key={directory.id} style={{ display: "flex", gap: 12, alignItems: "center", marginTop: 12 }}>
        <span style={{ flex: 1, overflowWrap: "anywhere" }}>{directory.path}{!directory.available && <small> — {label("unavailable")}</small>}</span>
        <Button danger disabled={pending || unreadable} aria-label={`${label("remove")} ${directory.path}`} onClick={() => void change(directory.id)}>{label("remove")}</Button>
      </li>)}
    </ul>}
  </div>;
}
