import type { Frame, Plan } from "../freefall/freefall-client";
import type { Input } from "./agent";
import { sameGeometry } from "./action-view";
import { terminals } from "./vendor/cost";

// Start ordinary tasks with a real observation. Keep up-front planning for
// multi-source, consequential or open-ended work. Obstacles can still replan.
export function simpleTask(task: string) {
  return (
    task.length <= 96 &&
    !/比较|分析|调查|对照|编写|总结|排查|配置|启用|修复|规划|研究|查资料|逐项|安装|授权|支付|付款|删除|发送|提交|上传|覆盖|登录|执行命令|compare|research|configure|install|upload|payment|delete|send|submit|login/i.test(
      task,
    ) &&
    task.split(/然后|接着|之后|\bthen\b/i).length < 3
  );
}

export class BackgroundMiss extends Error {
  constructor() {
    super("窗口未响应后台输入，已停止重复操作。请先核对窗口内容，可改用前台操控继续。");
  }
}
export function safeToRetry(task: string) {
  return (
    simpleTask(task) &&
    !/仅后台|后台执行|只用后台|不要.{0,5}鼠标|background only|清空|转账|转发|发给|购买|发布|分享|充值|打赏|保存|移除|卸载|下载|同步|注册|下单|支付|pay|publish|share|buy|save|download|remove/i.test(
      task,
    )
  );
}
export function normalInput(task: string, app: string, step: Input, plan: Plan) {
  if (terminals.test(app) || plan.confirm || step.risk !== "none" || step.sky?.effect !== "none")
    return false;
  const value = step.sky?.text;
  return (
    !!value &&
    value.trim().length > 0 &&
    task.includes(value) &&
    step.line === "type " + JSON.stringify(value) &&
    !/验证码|密码|令牌|凭据|密钥|口令|脚本|命令|password|secret|token|javascript:|data:|file:|sk-|[\x00-\x1f]/i.test(
      value,
    ) &&
    !/验证码|密码|令牌|凭据|密钥|口令|脚本|命令|password|secret|token|terminal/i.test(task)
  );
}

type Chain = { frame: Frame; id: string; point: number[]; input: Input };
export function canChain(
  frame: Frame,
  id: string,
  step: Input,
  plan: Plan,
  task: string,
  app: string,
): Chain | undefined {
  const input = step.thenType;
  if (
    !input ||
    plan.verb !== "click" ||
    plan.points.length !== 1 ||
    plan.confirm ||
    step.risk !== "none" ||
    !normalInput(task, app, input, plan)
  )
    return;
  return { frame, id, point: plan.points[0], input };
}
export function focusContains(chain: Chain, frame: Frame, id: string, plan: Plan) {
  if (
    !plan.focusBox ||
    plan.verb !== "type" ||
    plan.confirm ||
    chain.id !== id ||
    !sameGeometry(chain.frame, frame)
  )
    return false;
  const [x, y] = chain.point;
  const [l, t, r, b] = plan.focusBox;
  return x >= l && x < r && y >= t && y < b;
}
