// QQ 官方机器人（QQ 开放平台 API v2）REST 客户端。
//
// 职责：
//   1) access_token 生命周期管理（getAppAccessToken + 过期前刷新 + 并发去重）
//   2) 被动回复消息发送（/v2/users/{openid}/messages 与 /v2/groups/{group_openid}/messages）
//   3) 网关地址查询（GET /gateway）
//
// 协议要点（官方文档 bot.q.qq.com/wiki api-v2）：
//   - token 端点：POST https://api.bot.qq.com/app/getAppAccessToken {appId, clientSecret}
//     → {access_token, expires_in}（秒，一般 7200）。无需 Basic Auth。
//   - 正式与沙箱环境共用鉴权接口，按环境查询网关和发出被动回复。
export interface QqBotTokenProviderConfig {
  appId: string;
  clientSecret: string;
  sandbox?: boolean;
}

/** 可注入的 fetch（测试用）。签名与全局 fetch 一致。 */
export type QqBotFetch = (url: string, init?: RequestInit) => Promise<Response>;

const API_BASE = "https://api.bot.qq.com";
const SANDBOX_API_BASE = "https://sandbox.api.sgroup.qq.com";
const TOKEN_URL = `${API_BASE}/app/getAppAccessToken`;
const REQUEST_TIMEOUT_MS = 15_000;
/** token 过期前 5 分钟刷新，避免边界抖动 */
const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;

export interface QqBotSendTarget {
  /** private: 用户 openid；group: 群 openid */
  openid: string;
  chatType: "private" | "group";
}

export interface QqBotSendOptions {
  /** 被动回复必须携带的入站消息 id */
  msgId: string;
  /** 同一 msg_id 的第几次回复（1 起，单聊上限 4 / 群上限 5） */
  msgSeq: number;
}

export class QqBotApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string | number,
  ) {
    super(message);
    this.name = "QqBotApiError";
  }
}

type CredentialsInput = { appId?: unknown; appSecret?: unknown; sandbox?: unknown };

export function resolveQqBotCredentials(saved: CredentialsInput, input?: unknown): QqBotTokenProviderConfig {
  const draft = input && typeof input === "object" ? input as CredentialsInput : {};
  return {
    appId: (typeof draft.appId === "string" ? draft.appId : typeof saved.appId === "string" ? saved.appId : "").trim(),
    clientSecret: (typeof draft.appSecret === "string" ? draft.appSecret.trim() : "")
      || (typeof saved.appSecret === "string" ? saved.appSecret.trim() : ""),
    sandbox: typeof draft.sandbox === "boolean" ? draft.sandbox : saved.sandbox === true,
  };
}

export async function testQqBotConnection(saved: CredentialsInput, input?: unknown): Promise<{ ok: boolean; error?: string; detail?: Record<string, unknown> }> {
  const credentials = resolveQqBotCredentials(saved, input);
  if (!credentials.appId || !credentials.clientSecret) return { ok: false, error: "请填写 QQ 开放平台的 AppID / AppSecret" };
  try {
    const gatewayUrl = await new QqBotApiClient(credentials).getGatewayUrl();
    return { ok: true, detail: { gatewayUrl } };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function businessCode(body: Record<string, unknown>): number | string | undefined {
  for (const code of [body.code, body.err_code]) {
    if (typeof code === "number" && Number.isSafeInteger(code) && code !== 0) return code;
    if (typeof code === "string" && /^-?\d{1,10}$/.test(code) && Number(code) !== 0) return code;
  }
}

export class QqBotApiClient {
  private token: string = "";
  private tokenExpiresAt = 0;
  private tokenPromise: Promise<string> | null = null;

  constructor(
    private readonly config: QqBotTokenProviderConfig,
    private readonly fetchFn: QqBotFetch = (url, init) => fetch(url, init),
  ) {}

  /** 拿一个有效 token（过期前 5 分钟自动刷新；并发调用共享同一次刷新）。 */
  async getAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.token && now < this.tokenExpiresAt - TOKEN_REFRESH_MARGIN_MS) {
      return this.token;
    }
    if (!this.tokenPromise) {
      this.tokenPromise = this.refreshToken().finally(() => {
        this.tokenPromise = null;
      });
    }
    return this.tokenPromise;
  }

  private async refreshToken(): Promise<string> {
    const { res, data, validJson } = await this.fetchResponse("鉴权", TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        appId: this.config.appId,
        clientSecret: this.config.clientSecret,
      }),
    });
    const code = businessCode(data);
    if (String(code) === "10004") {
      throw new QqBotApiError("QQ Bot 鉴权失败（10004 机器人不存在）。请核对 QQ 开放平台同一个机器人的 AppID 和 AppSecret。", res.status, code);
    }
    if (!res.ok || code !== undefined) throw this.responseError("鉴权", res, data, code);
    if (!validJson || typeof data.access_token !== "string" || !data.access_token.trim()) {
      throw new QqBotApiError(`QQ Bot 鉴权响应无有效 access_token（HTTP ${res.status}）`, res.status);
    }
    const expiresInSec = Number(data.expires_in ?? 7200);
    this.token = data.access_token;
    this.tokenExpiresAt = Date.now() + (Number.isFinite(expiresInSec) && expiresInSec > 0 ? expiresInSec : 7200) * 1000;
    return this.token;
  }

  /** 查询 WebSocket 网关地址。 */
  async getGatewayUrl(): Promise<string> {
    const { res, data } = await this.request("网关查询", "/gateway");
    const url = typeof data.url === "string" ? URL.parse(data.url) : null;
    if (!url || url.protocol !== "wss:" || url.username || url.password) {
      throw new QqBotApiError(`QQ Bot 网关响应无有效 WSS 地址（HTTP ${res.status}）`, res.status);
    }
    return url.href;
  }

  /**
   * 被动回复一条文本消息。
   * msg_type 0 = 文本。富媒体需先走富媒体上传接口，当前版本只发文本。
   */
  async sendText(target: QqBotSendTarget, content: string, options: QqBotSendOptions): Promise<void> {
    const path = target.chatType === "group"
      ? `/v2/groups/${encodeURIComponent(target.openid)}/messages`
      : `/v2/users/${encodeURIComponent(target.openid)}/messages`;
    await this.request("消息回复", path, {
      method: "POST",
      body: JSON.stringify({
        msg_type: 0,
        content,
        msg_id: options.msgId,
        msg_seq: options.msgSeq,
      }),
    });
  }

  private async request(operation: string, path: string, init?: RequestInit) {
    const token = await this.getAccessToken();
    const base = this.config.sandbox ? SANDBOX_API_BASE : API_BASE;
    const { res, data, validJson } = await this.fetchResponse(operation, `${base}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Authorization: `QQBot ${token}`,
        ...(init?.headers ?? {}),
      },
    });
    const code = businessCode(data);
    // 发送接口的 201/202 表示平台已受理异步处理。
    if (!res.ok || (res.status === 200 && code !== undefined)) throw this.responseError(operation, res, data, code);
    if (!validJson) throw new QqBotApiError(`QQ Bot ${operation}响应不是有效 JSON（HTTP ${res.status}）`, res.status);
    return { res, data };
  }

  private async fetchResponse(operation: string, url: string, init: RequestInit) {
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    let res: Response;
    let body: string;
    try {
      res = await this.fetchFn(url, { ...init, redirect: "error", signal });
      body = await res.text();
    } catch {
      throw new QqBotApiError(signal.aborted ? `QQ Bot ${operation}超时（15 秒）` : `QQ Bot ${operation}无法连接 QQ 开放平台`, 0);
    }
    try {
      const parsed: unknown = body ? JSON.parse(body) : {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { res, data: parsed as Record<string, unknown>, validJson: true };
      }
    } catch {
      // 保留状态码，由调用方区分 HTTP 错误和无效响应。
    }
    return { res, data: {}, validJson: false };
  }

  private responseError(operation: string, res: Response, data: Record<string, unknown>, code?: string | number): QqBotApiError {
    let detail = typeof data.message === "string" ? data.message : typeof data.msg === "string" ? data.msg : "";
    for (const secret of [this.config.clientSecret, this.config.appId, this.token]) {
      if (secret) detail = detail.replaceAll(secret, "[已隐藏]");
    }
    detail = detail.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 300);
    return new QqBotApiError(`QQ Bot ${operation}失败（HTTP ${res.status}${code === undefined ? "" : `，错误码 ${code}`}）${detail ? ` ${detail}` : ""}`, res.status, code);
  }
}
