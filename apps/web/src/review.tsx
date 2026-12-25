/** Review: how the day went, what is still open, one line for the Daily log, and the week. */
import { useMemo, useState } from "react";
import { useStore, useT } from "../../mobile/src/store/provider";
import { addDays } from "../../mobile/src/tasks/dates";
import { relativeDay, weekdayName, weekdayShort } from "../../mobile/src/tasks/format";
import { addToDailyLog, dayReview, weekReview } from "../../mobile/src/tasks/review";
import { useTasks } from "../../mobile/src/tasks/use-tasks";
import { DaySheet } from "./day-sheet";
import { showToast } from "./toast";
import type { Task } from "../../mobile/src/tasks/model";

export function ReviewPage() {
  const { t, lang } = useT();
  const store = useStore();
  const { tasks, today } = useTasks();
  const day = useMemo(() => dayReview(tasks, today), [tasks, today]);
  const week = useMemo(() => weekReview(tasks, today), [tasks, today]);
  const [line, setLine] = useState("");
  const total = day.done.length + day.open.length;
  const peak = Math.max(1, ...week.days.map((d) => d.done));
  const moveTo = (id: string, to: string, before: string | null) => {
    store.updateTask(id, { day: to });
    const message =
      to === addDays(today, 1)
        ? t("movedToTomorrow", { n: 1 })
        : t("movedToDay", { n: 1, day: relativeDay(lang, to, today) });
    showToast(message, {
      label: t("undo"),
      run: () => store.updateTask(id, { day: before }),
    });
  };
  const [asking, setAsking] = useState<Task | null>(null);
  return (
    <div className="page">
      {asking && (
        <DaySheet
          today={today}
          first={addDays(today, 1)}
          onPick={(to) => moveTo(asking.id, to, asking.day)}
          onClose={() => setAsking(null)}
        />
      )}
      <div className="hero">
        <div className="grow">
          <h2 className="title">{t("reviewTitle")}</h2>
          <div className="sub">{t("reviewDoneOf", { done: day.done.length, total })}</div>
        </div>
      </div>

      {day.done.length > 0 && (
        <section>
          <div className="label">{t("actionDone")}</div>
          <div className="card">
            {day.done.map((x) => (
              <div className="row" key={x.id}>
                <span className="grow name done-name">{x.title}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section>
        <div className="label">{t("reviewOpen")}</div>
        {day.open.length === 0 ? (
          <div className="sub">{t("reviewNothingOpen")}</div>
        ) : (
          <div className="card">
            {day.open.map((x) => (
              <div className="row review-open" key={x.id}>
                <span className="grow name">{x.title}</span>
                {/* moving or letting go of a repeating task would change all its days */}
                {x.repeat === "none" && (
                  <>
                    <button
                      className="btn ghost small"
                      onClick={() => moveTo(x.id, addDays(today, 1), x.day)}
                    >
                      {t("moveToTomorrow")}
                    </button>
                    <button className="btn ghost small" onClick={() => setAsking(x)}>
                      {t("pickDay")}
                    </button>
                    <button
                      className="btn ghost small"
                      onClick={() => {
                        const steps = store.subtasksOf(x.id);
                        store.deleteTask(x.id);
                        showToast(t("letGone", { n: 1 }), {
                          label: t("undo"),
                          run: () => {
                            store.restoreTask(x);
                            for (const st of steps) store.restoreTask(st);
                          },
                        });
                      }}
                    >
                      {t("letGo")}
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <form
        className="review-line"
        onSubmit={(e) => {
          e.preventDefault();
          if (line.trim() === "") return;
          addToDailyLog(store, today, line);
          setLine("");
          showToast(t("reviewSaved"));
        }}
      >
        <label className="grow">
          <span className="label-s">{t("reviewLine")}</span>
          <input className="field" value={line} onChange={(e) => setLine(e.target.value)} />
        </label>
        <button className="btn" disabled={line.trim() === ""}>
          {t("reviewSave")}
        </button>
      </form>

      <section>
        <div className="label">{t("reviewWeek")}</div>
        {week.total === 0 ? (
          <div className="sub">{t("reviewQuiet")}</div>
        ) : (
          <div className="card week">
            <div className="bars" role="img" aria-label={t("reviewWeekTotal", { n: week.total })}>
              {week.days.map((d) => (
                <div className="bar-col" key={d.day}>
                  <span className="bar-n">{d.done || ""}</span>
                  <span
                    className={`bar${d.day === week.best ? " best" : ""}`}
                    style={{ height: `${Math.max(4, (d.done / peak) * 96)}px` }}
                  />
                  <span className="bar-d">{weekdayShort(lang, d.day)}</span>
                </div>
              ))}
            </div>
            <div className="sub">
              <b>{t("reviewWeekTotal", { n: week.total })}</b>
              {week.best && ` · ${t("reviewBest", { day: weekdayName(lang, week.best) })}`}
            </div>
            <div className="review-lists">
              {week.byList.map((l) => (
                <span className="chip" key={l.list}>
                  {l.list ? `#${l.list}` : t("reviewNoList")} · {l.done}
                </span>
              ))}
            </div>
          </div>
        )}
        <div className="plan-bar">
          <a className="btn ghost" href="#/plan-week">
            {t("planWeek")}
          </a>
        </div>
      </section>
    </div>
  );
}
