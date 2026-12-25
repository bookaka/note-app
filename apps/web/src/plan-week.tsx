/** Plan next week: give what is open a day from Monday to Sunday (the rules are in tasks/plan.ts). */
import { useMemo, useState } from "react";
import { useStore, useT } from "../../mobile/src/store/provider";
import { rangeLabel } from "../../mobile/src/tasks/dates";
import { relativeDay, weekdayName, weekdayShort } from "../../mobile/src/tasks/format";
import type { Task } from "../../mobile/src/tasks/model";
import { nextWeek, planWeek, weekChoices } from "../../mobile/src/tasks/plan";
import { useTasks } from "../../mobile/src/tasks/use-tasks";
import { showToast } from "./toast";
import { go } from "./ui";

export function PlanWeekPage() {
  const { t, lang } = useT();
  const store = useStore();
  const { tasks, today } = useTasks();
  const week = useMemo(() => nextWeek(today), [today]);
  const choices = useMemo(() => weekChoices(tasks, today, week), [tasks, today, week]);
  const [days, setDays] = useState<ReadonlyMap<string, string>>(new Map());
  const all = [...choices.earlier, ...choices.today, ...choices.someday];
  const changed = all.filter((x) => days.has(x.id) && days.get(x.id) !== x.day).length;
  /** Puts a task on a day; the same day again takes the choice back. */
  const choose = (id: string, day: string) =>
    setDays((cur) => {
      const next = new Map(cur);
      if (next.get(id) === day) next.delete(id);
      else next.set(id, day);
      return next;
    });
  const save = () => {
    const before = planWeek(store, all, days);
    showToast(t("planWeekSaved", { n: before.length }), {
      label: t("undo"),
      run: () => {
        for (const b of before) store.updateTask(b.id, { day: b.day });
      },
    });
    go("#/review");
  };
  const section = (title: string, list: Task[]) =>
    list.length > 0 && (
      <section>
        <div className="label">
          {title} · {list.length}
        </div>
        <div className="card">
          {list.map((x) => (
            <div className="row week-row" key={x.id}>
              <span className="grow">
                <span className="name">{x.title}</span>
                <span className="meta">
                  {[x.day !== null ? relativeDay(lang, x.day, today) : "", rangeLabel(x, lang)]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <span className="week-days" role="group" aria-label={x.title}>
                {week.map((d) => {
                  const on = (days.get(x.id) ?? x.day) === d;
                  return (
                    <button
                      key={d}
                      className={`chip${on ? " on" : ""}`}
                      aria-pressed={on}
                      aria-label={weekdayName(lang, d)}
                      onClick={() => choose(x.id, d)}
                    >
                      {weekdayShort(lang, d)}
                    </button>
                  );
                })}
              </span>
            </div>
          ))}
        </div>
      </section>
    );
  return (
    <div className="page">
      <div className="hero">
        <div className="grow">
          <h2 className="title">{t("planWeek")}</h2>
          <div className="sub">{t("planWeekHint")}</div>
        </div>
      </div>
      {all.length === 0 && <div className="empty">{t("planNothing")}</div>}
      {section(t("planWeekOpen"), choices.earlier)}
      {section(t("planWeekOn"), choices.today)}
      {section(t("planSomeday"), choices.someday)}
      <div className="plan-bar">
        <a className="btn ghost" href="#/review">
          {t("cancel")}
        </a>
        <button className="btn" disabled={changed === 0} onClick={save}>
          {t("planWeekSave", { n: changed })}
        </button>
      </div>
    </div>
  );
}
