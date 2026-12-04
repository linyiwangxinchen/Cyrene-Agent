import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Checkbox, Space } from "antd";
import { IDENTITY_SHARING_DIMENSIONS, type ChannelIdentityApi, type IdentitySharingDimension, type IdentitySharingPreferences, type OwnerIdentitySnapshot } from "../../../../shared/channel-identity";

const emptySharing = (): IdentitySharingPreferences => ({ facts: false, relationship: false, addressing: false, expression: false });
const labels: Record<IdentitySharingDimension, string> = { facts: "事实记忆", relationship: "关系", addressing: "称呼", expression: "表达偏好" };

export function ChannelIdentityPanel({ api }: { api: ChannelIdentityApi }) {
  const [snapshot, setSnapshot] = useState<OwnerIdentitySnapshot>({ revision: 0, candidates: [], links: [] });
  const [sessionId, setSessionId] = useState("");
  const [sharing, setSharing] = useState(emptySharing);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const refresh = useCallback(async () => {
    try { setSnapshot(await api.list()); setError(undefined); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  }, [api]);
  useEffect(() => { void refresh(); }, [refresh]);
  const select = (id: string) => {
    setSessionId(id); setConfirmed(false);
    setSharing({ ...(snapshot.links.find(link => link.sessionId === id)?.sharing ?? emptySharing()) });
  };
  const run = async (task: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(true);
    try {
      const result = await task();
      if (!result.ok) throw new Error(result.error || "本人关联未保存");
      setConfirmed(false); await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  return <section className="cy-settings-card" aria-label="跨端本人关联">
    <h3>跨端本人关联</h3>
    <p>明确告诉昔涟哪个私聊是你本人，再分别选择与桌面共享的内容。事实项包含资料与有来源的聊天事实。开启事实记忆后，该私聊也可以接收 Work 的通知。其他联系人仍独立；这不会合并聊天记录或授予工具权限。</p>
    {error && <Alert type="error" showIcon title={error} />}
    <label>本人使用的私聊
      <select aria-label="本人使用的私聊" value={sessionId} disabled={busy} onChange={event => select(event.target.value)} style={{ width: "100%", padding: 8, margin: "8px 0" }}>
        <option value="">请选择已收到消息的私聊</option>
        {snapshot.candidates.map(candidate => <option key={candidate.sessionId} value={candidate.sessionId}>{candidate.channel} · {candidate.label}</option>)}
      </select>
    </label>
    {!snapshot.candidates.length && <p>请先连接微信等渠道，并用本人的账号向昔涟发一条消息，然后刷新。</p>}
    <Space wrap>{IDENTITY_SHARING_DIMENSIONS.map(dimension => <Checkbox key={dimension} checked={sharing[dimension]} disabled={!sessionId || busy} onChange={event => setSharing(current => ({ ...current, [dimension]: event.target.checked }))}>{labels[dimension]}</Checkbox>)}</Space>
    <p><Checkbox checked={confirmed} disabled={!sessionId || busy} onChange={event => setConfirmed(event.target.checked)}>我确认这个私聊是我本人，允许按以上范围与桌面共享</Checkbox></p>
    <Space wrap>
      <Button type="primary" disabled={!sessionId || !confirmed} loading={busy} onClick={() => void run(() => api.save({ sessionId, confirmSelf: true, sharing }))}>确认本人并保存</Button>
      <Button disabled={busy} onClick={() => void refresh()}>刷新本人关联</Button>
    </Space>
    {snapshot.links.map(link => <article key={link.sessionId} style={{ borderTop: "1px solid var(--border-color, #ddd)", padding: "12px 0", marginTop: 12 }}>
      <strong>{link.channel} · {link.label}</strong>
      <p>共享：{IDENTITY_SHARING_DIMENSIONS.filter(dimension => link.sharing[dimension]).map(dimension => labels[dimension]).join("、") || "均未开启"}</p>
      <Space wrap>
        <Button disabled={busy || !snapshot.candidates.some(candidate => candidate.sessionId === link.sessionId)} onClick={() => select(link.sessionId)}>调整共享范围</Button>
        <Button danger disabled={busy} onClick={() => void run(() => api.revoke(link.sessionId))}>撤销本人关联</Button>
      </Space>
    </article>)}
    <p>撤销后立即停止跨端读取；各端原有记忆仍留在原处，不会自动删除或复制到其他联系人。</p>
  </section>;
}
