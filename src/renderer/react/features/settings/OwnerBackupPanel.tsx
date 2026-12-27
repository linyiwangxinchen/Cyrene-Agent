import { Volumes } from "./NotebookPages";
import "./personal-life.css";
import { useEffect, useRef, useState } from "react";
import { Alert, Button, Checkbox, Input, Modal, Popconfirm } from "antd";
import { Archive, Download, Upload } from "lucide-react";
import type { BackupReply, BackupRequest } from "../../../../shared/owner-backup";
const names = { memory: "记忆", "personal-life": "独处手记", relationship: "相处记录" } as const;
const run = (req: BackupRequest) => window.ownerBackup!.run(req);
function message(e: unknown) {
  const text = String(e);
  if (text.includes("PRIVATE")) return "请在允许查看手记后再打开这份副本。";
  if (text.includes("BASE")) return "缺少增量基线，请先导入前一份备份。";
  if (text.includes("STALE")) return "预览后本机记录有变化，请重新导入核对。";
  if (text.includes("BUSY")) return "正在独处或合并，请稍后再试。";
  if (text.includes("SIZE")) return "备份超过容量限制。";
  if (text.includes("EXPIRED")) return "预览已过期，请重新选择备份。";
  return "无法处理备份，请检查文件、口令和连接。";
}
function encode(bytes: Uint8Array) {
  let value = "";
  for (let i = 0; i < bytes.length; i += 16384) value += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(value);
}
export function OwnerBackupPanel({ onChanged }: { onChanged: () => void }) {
  const [state, status] = useState<BackupReply>(),
    [mode, setMode] = useState<"export" | "import" | "review">();
  const [password, secret] = useState(""),
    [incremental, delta] = useState(false);
  const [preview, show] = useState<BackupReply>(),
    [file, choose] = useState<File>();
  const [keep, copies] = useState(true),
    [busy, wait] = useState(false),
    [note, tell] = useState(""),
    [error, fail] = useState("");
  const [openVolumes, setOpenVolumes] = useState(false);
  const [record, selectRecord] = useState<string>();
  const [offset, page] = useState(0),
    [pending, list] = useState<BackupReply>(),
    [detail, inspect] = useState<string>();
  const token = useRef(""),
    generation = useRef(0);
  function cancel() {
    setOpenVolumes(false);
    selectRecord(undefined);
    generation.current++;
    if (token.current) void run({ op: "cancel", token: token.current }).catch(() => {});
    token.current = "";
    secret("");
    choose(undefined);
    show(undefined);
    setMode(undefined);
    list(undefined);
    inspect(undefined);
    page(0);
    wait(false);
    fail("");
  }
  function refresh() {
    if (window.ownerBackup)
      void run({ op: "status" })
        .then(status)
        .catch(() => {});
  }
  useEffect(() => {
    refresh();
    function conceal() {
      if (document.hidden) cancel();
    }
    function closed(e: StorageEvent) {
      if (e.key === "cyrene.closeNotebook") cancel();
    }
    window.addEventListener("storage", closed);
    document.addEventListener("visibilitychange", conceal);
    return () => {
      generation.current++;
      window.removeEventListener("storage", closed);
      document.removeEventListener("visibilitychange", conceal);
      if (token.current) void run({ op: "cancel", token: token.current }).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (mode !== "review") return;
    let live = true;
    void run({ op: "pending", offset })
      .then((r) => {
        if (live) list(r);
      })
      .catch((e) => {
        if (live) fail(message(e));
      });
    return () => {
      live = false;
    };
  }, [mode, offset]);
  if (!window.ownerBackup || !state) return null;
  async function processFile() {
    if (busy) return;
    const version = ++generation.current;
    const current = () => generation.current === version;
    wait(true);
    fail("");
    tell("");
    try {
      if (mode === "export") {
        const result = await run({ op: "export", password, incremental });
        if (!result.token || !result.bytes) throw Error();
        if (!current()) {
          await run({ op: "cancel", token: result.token });
          return;
        }
        token.current = result.token;
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        for (let cursor = 0; cursor < result.bytes; ) {
          const part = await run({ op: "read", token: result.token, offset: cursor });
          if (!current()) return;
          if (!part.data || !part.bytes || part.bytes <= cursor) throw Error();
          chunks.push(Uint8Array.from(atob(part.data), (s) => s.charCodeAt(0)));
          cursor = part.bytes;
        }
        const url = URL.createObjectURL(new Blob(chunks, { type: "application/octet-stream" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = "Cyrene-" + (incremental ? "增量" : "完整") + "-" + Date.now() + ".cyrene";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        show(result);
        secret("");
        return;
      }
      if (preview?.digest && preview.token) {
        const result = await run({ op: "apply", token: preview.token, digest: preview.digest, keepCopies: keep });
        if (!current()) return;
        token.current = "";
        cancel();
        refresh();
        onChanged();
        const rows = Object.values(result.summary ?? {});
        tell(
          "已合并。新增 " +
            rows.reduce((a, r) => a + r.added, 0) +
            " 条，合并 " +
            rows.reduce((a, r) => a + r.merged, 0) +
            " 条。"
        );
        return;
      }
      if (!file || file.size > 128 * 1024 * 1024 || !file.size) throw Error("SIZE");
      for (let cursor = 0; cursor < file.size; cursor += 262144) {
        const bytes = new Uint8Array(await file.slice(cursor, cursor + 262144).arrayBuffer());
        if (!current()) return;
        const result = await run({
          op: "upload",
          token: token.current || undefined,
          offset: cursor,
          data: encode(bytes),
        });
        if (!result.token) throw Error();
        if (!current()) {
          await run({ op: "cancel", token: result.token });
          return;
        }
        token.current = result.token;
      }
      const result = await run({ op: "preview", password, token: token.current });
      if (current()) {
        show(result);
        secret("");
      }
    } catch (e) {
      if (current()) {
        if (token.current) void run({ op: "cancel", token: token.current }).catch(() => {});
        token.current = "";
        show(undefined);
        fail(message(e));
      }
    } finally {
      if (current()) wait(false);
    }
  }
  const storage = state.storage,
    ratio = Math.min(1, (storage?.bytes ?? 0) / 16777216);
  return (
    <section className="cy-backup">
      <header>
        <Archive size={18} />
        <strong>收存与备份</strong>
        <small>{state.exportedAt ? "上次导出 " + new Date(state.exportedAt).toLocaleString() : "尚未导出"}</small>
      </header>
      <p>
        活跃手记 {state.workCount ?? 0} / 512 件 · {((storage?.bytes ?? 0) / 1048576).toFixed(2)} / 16 MiB · 已收存{" "}
        {storage?.archived ?? 0} 件
        {storage?.archivedBytes ? " · " + (storage.archivedBytes / 1048576).toFixed(2) + " MiB" : ""}
      </p>
      <progress max="1" aria-label="活跃手记容量" value={ratio} />
      {(ratio >= 0.875 || (state.workCount ?? 0) >= 480) && (
        <small>活跃手记接近上限，符合条件的旧稿将按季度收存。</small>
      )}
      <div className="cy-life__bar">
        <Button type="primary" icon={<Download size={15} />} onClick={() => setMode("export")}>
          导出备份
        </Button>
        <Button icon={<Upload size={15} />} onClick={() => setMode("import")}>
          导入合并
        </Button>
        {!!storage?.archived && state.revision != null && (
          <Button onClick={() => setOpenVolumes((v) => !v)}>{openVolumes ? "合上旧卷" : "旧卷目录"}</Button>
        )}
        {!!state.pending && <Button onClick={() => setMode("review")}>待核实与保留副本 · {state.pending}</Button>}
      </div>
      {openVolumes && state.revision != null && (
        <div className="cy-life">
          <Volumes revision={state.revision} />
        </div>
      )}
      {note && <p role="status">{note}</p>}
      <Modal
        title={mode === "export" ? "导出备份" : mode === "review" ? "待核实与保留副本" : "导入合并"}
        open={!!mode}
        onCancel={cancel}
        footer={null}
        destroyOnHidden
        maskClosable={!busy}
        className="cy-settings-theme-modal"
      >
        {mode === "review" ? (
          <div className="cy-backup-review">
            <p>这些记录尚未进入对话。仅本人可以在这里查阅。</p>
            {pending?.records?.map((row) => (
              <button
                key={row.id}
                type="button"
                onClick={async () => {
                  const n = ++generation.current;
                  try {
                    const r = await run({ op: "inspect", id: row.id });
                    if (n === generation.current) {
                      selectRecord(row.id);
                      inspect(r.detail);
                    }
                  } catch (e) {
                    if (n === generation.current) fail(message(e));
                  }
                }}
              >
                {names[row.kind.split("/")[0] as keyof typeof names]} · {row.kind.split("/")[1]}{" "}
                {row.at ? new Date(row.at).toLocaleDateString() : ""}
              </button>
            ))}
            <Button disabled={!offset} onClick={() => page(offset - 20)}>
              上一页
            </Button>
            <Button disabled={offset + 20 >= (pending?.pending ?? 0)} onClick={() => page(offset + 20)}>
              下一页
            </Button>
            {detail && (
              <>
                <pre>{detail}</pre>
                <Button onClick={() => inspect(undefined)}>收起</Button>
                {record && (
                  <Popconfirm
                    title="只删除这份待核实副本？本机原记录不受影响。"
                    okText="删除"
                    cancelText="取消"
                    onConfirm={async () => {
                      const n = ++generation.current;
                      try {
                        await run({ op: "discard", id: record });
                        if (n !== generation.current) return;
                        inspect(undefined);
                        refresh();
                        list(await run({ op: "pending", offset }));
                      } catch (e) {
                        if (n === generation.current) fail(message(e));
                      }
                    }}
                  >
                    <Button danger>删除这份副本</Button>
                  </Popconfirm>
                )}
              </>
            )}
          </div>
        ) : preview?.summary ? (
          <div className="cy-backup-diff">
            {Object.entries(preview.summary).map(([k, s]) => (
              <p key={k}>
                <strong>{names[k as keyof typeof names]}</strong>
                <br />
                新增 {s.added} · 跳过 {s.skipped} · 合并 {s.merged} · 冲突 {s.conflicts} · 撤回 {s.removed} ·
                待核实 {s.pending}
              </p>
            ))}
            <p>原会话不在备份中。无法验证出处的内容只可查阅，不参与对话。</p>
            <Checkbox checked={keep} onChange={(e) => copies(e.target.checked)}>
              冲突时保留本机，并另存对方版本
            </Checkbox>
          </div>
        ) : preview ? (
          <p>下载已发起。确认文件已保存后，才会把这次导出作为下次增量的起点。</p>
        ) : (
          <>
            <p>备份含记忆、私密手记和相处记录。只导入本人信任的文件。请保管好口令，丢失后无法恢复。</p>
            {mode === "import" ? (
              <input
                type="file"
                aria-label="选择备份文件"
                accept=".cyrene"
                onChange={(e) => choose(e.target.files?.[0])}
              />
            ) : (
              <Checkbox disabled={!state.baseline} checked={incremental} onChange={(e) => delta(e.target.checked)}>
                仅导出上次备份后的变化
              </Checkbox>
            )}
            <Input.Password
              aria-label="备份口令"
              placeholder="备份口令，至少 10 个字符"
              autoComplete="new-password"
              value={password}
              onChange={(e) => secret(e.target.value)}
              style={{ marginBlock: 12 }}
            />
          </>
        )}
        {error && <Alert type="error" title={error} />}
        <div className="cy-backup-actions">
          <Button disabled={busy && !!preview} onClick={cancel}>
            取消
          </Button>
          {mode !== "review" && (
            <Button
              type="primary"
              loading={busy}
              disabled={!preview && (password.length < 10 || (mode === "import" && !file))}
              onClick={async () => {
                if (mode === "export" && preview?.token) {
                  try {
                    await run({ op: "saved", token: preview.token });
                    token.current = "";
                    cancel();
                    refresh();
                    tell("已记录本次导出。");
                  } catch (e) {
                    fail(message(e));
                  }
                } else void processFile();
              }}
            >
              {mode === "export" ? (preview ? "已保存" : "加密导出") : preview ? "确认合并" : "预览差异"}
            </Button>
          )}
        </div>
      </Modal>
    </section>
  );
}
