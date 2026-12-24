/** The last weeks of a repeating task: a small grid of days (Monday first), done or missed. */
import { useT } from "../../mobile/src/store/provider";
import { longDate, weekdayShort } from "../../mobile/src/tasks/format";
import { taskHistory, type DayState } from "../../mobile/src/tasks/history";
import type { Task } from "../../mobile/src/tasks/model";
import { Icon } from "./ui";

export const DAY_LABEL = {
  done: "historyDone",
  missed: "historyMissed",
  today: "historyToday",
} as const satisfies Partial<Record<DayState, string>>;

export function TaskHistory({ task, today }: { task: Task; today: string }) {
  const { t, lang } = useT();
  const h = taskHistory(task, today);
  return (
    <div>
      <div className="label-s">{t("historyTitle")}</div>
      {h.total === 0 ? (
        <div className="sub">{t("historyNone")}</div>
      ) : (
        <>
          <div className="hist" role="list" aria-label={t("historyTitle")}>
            {h.weeks[0]!.map((d) => (
              <span key={d.day} className="hist-wd" aria-hidden>
                {weekdayShort(lang, d.day)}
              </span>
            ))}
            {h.weeks.flat().map((d) => {
              const label =
                d.state === "off"
                  ? undefined
                  : `${longDate(lang, d.day)}: ${t(DAY_LABEL[d.state])}`;
              return (
                <span
                  key={d.day}
                  className={`hist-day ${d.state}`}
                  role={label ? "listitem" : undefined}
                  aria-hidden={label ? undefined : true}
                  aria-label={label}
                  title={label}
                >
                  {d.state === "done" ? <Icon name="check" size={13} /> : Number(d.day.slice(8))}
                </span>
              );
            })}
          </div>
          <div className="sub">
            {t("historyRecent", { n: h.recent })} · {t("historyTotal", { n: h.total })}
          </div>
        </>
      )}
    </div>
  );
}
