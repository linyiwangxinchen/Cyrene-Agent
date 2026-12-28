import { Switch } from "antd";
import { ArrowRight, BookOpen, LockKeyhole, Waves } from "lucide-react";
import type { LifeDeskView, LifePolicy } from "../../../../shared/personal-life";

export type Activity = "garden" | "press";

// A closed desk carries counts only. Never infer which cells were planted or a page's contents.
function GardenCover() {
  return (
    <svg viewBox="-80 -80 160 160" aria-hidden="true" className="cy-life-cover__ring">
      {[32, 41, 57, 69].map((r) => (
        <circle key={r} r={r} fill="none" stroke="currentColor" opacity=".27" />
      ))}
      {Array.from({ length: 9 }, (_, i) => (
        <g key={i} transform={`rotate(${40 * i}) translate(0 -57)`}>
          <circle r="13" fill="var(--rb-surface-elevated)" stroke="currentColor" strokeOpacity=".54" />
          <circle r="9.5" fill="none" stroke="currentColor" strokeDasharray="2 2.5" strokeOpacity=".55" />
          <path d="M0-5 Q1-1 5 0 Q1 1 0 5 Q-1 1 -5 0 Q-1-1 0-5Z" fill="currentColor" opacity=".72" />
        </g>
      ))}
      <Waves x={-14} y={-14} width={28} height={28} strokeWidth={1.5} />
    </svg>
  );
}

function PressCover() {
  return (
    <div className="cy-life-cover__book" aria-hidden="true">
      <BookOpen size={27} strokeWidth={1.45} />
      <i />
      <i />
      <i />
    </div>
  );
}

export function LifeActivities({
  view,
  disabled,
  locked,
  full,
  configure,
  open,
}: {
  view: LifeDeskView;
  disabled: boolean;
  locked: boolean;
  full: boolean;
  configure: (patch: Partial<LifePolicy>) => void;
  open: (target: Activity) => void;
}) {
  const { policy } = view;
  const status = locked
    ? "暂不可用"
    : !policy.enabled
      ? "独处未开启"
      : !policy.automatic
        ? "自动独处未开启"
        : policy.learnFromChoices === false
          ? "偏好积累未开启"
          : !view.model
            ? "待配置模型"
            : undefined;
  const snapshot = locked ? undefined : view.snapshot;
  const garden = snapshot?.garden,
    press = snapshot?.press;
  return (
    <div className="cy-life-covers">
      {(["garden", "press"] as const).map((type) => {
        const pond = type === "garden";
        const name = pond ? "潮汐花圃" : "三日小刊";
        const enabled = (pond ? policy.tideGarden : policy.littlePress) !== false;
        const exists = !locked && (pond ? view.hasGarden : view.hasPress);
        const detail = pond
          ? garden
            ? `${garden.flowers} 株浮花${garden.remaining == null ? "" : " · 最少余光 " + garden.remaining + "/6"}`
            : exists
              ? "已有停留记录"
              : "还没有停留"
          : press
            ? `本期还可动笔 ${press.remaining} 回`
            : exists
              ? "已有小刊记录"
              : "还没有开刊";
        return (
          <section className={"cy-life-cover is-" + type} key={type}>
            <div className="cy-life__bar cy-life__heading">
              <h4>{name}</h4>
              {policy.enabled && (
                <Switch
                  aria-label={name}
                  checked={enabled}
                  disabled={disabled || (locked && !enabled)}
                  onChange={(value) => configure(pond ? { tideGarden: value } : { littlePress: value })}
                />
              )}
            </div>
            <div className="cy-life-cover__body">
              {pond ? <GardenCover /> : <PressCover />}
              <div>
                <span className="cy-life-cover__state">{!enabled ? "已暂停" : (status ?? detail)}</span>
                <p>
                  {pond
                    ? "她会在九个花位间照料浮花，留下每次停留的水势和变化。"
                    : "每期有三次动笔的机会，分在不同日子。成刊后可以翻看原稿和取舍。"}
                </p>
                {exists && (
                  <button type="button" disabled={disabled} onClick={() => open(type)}>
                    {!full && <LockKeyhole size={13} />}
                    {pond ? "查看花圃" : "翻开小刊"}
                    <ArrowRight size={14} />
                  </button>
                )}
              </div>
            </div>
          </section>
        );
      })}
      <p>
        {locked
          ? "符合独处条件后才能查看记录。"
          : !policy.enabled || !policy.automatic || policy.learnFromChoices === false
            ? "花圃和小刊需要开启自动独处和偏好积累。手动独处不会启动这两项活动。"
            : "她会在自动独处时自己选择活动。暂停会保留记录，花圃和小刊共用独处额度。"}
        {!full && !locked && (view.hasGarden || view.hasPress) && "查看记录会同时翻开私人手记。"}
      </p>
    </div>
  );
}
