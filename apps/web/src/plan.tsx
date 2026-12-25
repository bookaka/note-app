/** Plan my day: pick what today is for, put it in order, start the day (two short steps). */
import { useMemo, useState } from "react";
import { useStore, useT } from "../../mobile/src/store/provider";
import { rangeLabel } from "../../mobile/src/tasks/dates";
import { relativeDay } from "../../mobile/src/tasks/format";
import type { Task } from "../../mobile/src/tasks/model";
import {
  moveItem,
  moveTo,
  planChoices,
  startDay,
  startingOrder,
} from "../../mobile/src/tasks/plan";
import { useTasks } from "../../mobile/src/tasks/use-tasks";
import { showToast } from "./toast";
import { go, Icon } from "./ui";

export function PlanPage() {
  const { t, lang } = useT();
  const store = useStore();
  const { tasks, today } = useTasks();
  const choices = useMemo(() => planChoices(tasks, today), [tasks, today]);
  // what is already today is in the plan from the start
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(choices.today.map((x) => x.id)),
  );
  const [step, setStep] = useState<1 | 2>(1);
  const [order, setOrder] = useState<Task[]>([]);
  const [dragged, setDragged] = useState<string | null>(null);
  const all = [...choices.earlier, ...choices.today, ...choices.someday];
  const toggle = (id: string) =>
    setPicked((p) => {
      const next = new Set(p);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const next = () => {
    setOrder(startingOrder(all.filter((x) => picked.has(x.id))));
    setStep(2);
  };
  const start = () => {
    const before = startDay(store, order, today);
    store.setSetting("lastPlanned", today);
    showToast(t("planStarted", { n: order.length }), {
      label: t("undo"),
      run: () => {
        for (const b of before) store.updateTask(b.id, { day: b.day });
      },
    });
    go("#/");
  };
  const section = (title: string, list: Task[]) =>
    list.length > 0 && (
      <section>
        <div className="label">
          {title} · {list.length}
        </div>
        <div className="card">
          {list.map((x) => (
            <div className="row" key={x.id}>
              <button
                className={`tick${picked.has(x.id) ? " done" : ""}`}
                role="checkbox"
                aria-checked={picked.has(x.id)}
                aria-label={x.title}
                onClick={() => toggle(x.id)}
              >
                {picked.has(x.id) && <Icon name="check" size={14} />}
              </button>
              <span className="grow">
                <span className="name">{x.title}</span>
                <span className="meta">
                  {x.day !== null && x.day < today ? relativeDay(lang, x.day, today) : ""}
                  {rangeLabel(x, lang)}
                </span>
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
          <h2 className="title">{t("planTitle")}</h2>
          <div className="sub">{step === 1 ? t("planPick") : t("planOrderHint")}</div>
        </div>
      </div>
      {step === 1 ? (
        <>
          {all.length === 0 && <div className="empty">{t("planNothing")}</div>}
          {section(t("planEarlier"), choices.earlier)}
          {section(t("planOnToday"), choices.today)}
          {section(t("planSomeday"), choices.someday)}
          <div className="plan-bar">
            <a className="btn ghost" href="#/">
              {t("cancel")}
            </a>
            <button className="btn" disabled={picked.size === 0} onClick={next}>
              {t("planNext", { n: picked.size })}
            </button>
          </div>
        </>
      ) : (
        <>
          <ol className="card plan-order">
            {order.map((x, i) => (
              <li
                className={`row${dragged === x.id ? " dragged" : ""}`}
                key={x.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", x.id);
                  setDragged(x.id);
                }}
                onDragOver={(e) => {
                  if (dragged === null) return;
                  e.preventDefault();
                  // the list takes its new order while dragging, once the pointer is past the middle
                  const from = order.findIndex((o) => o.id === dragged);
                  const box = e.currentTarget.getBoundingClientRect();
                  const below = e.clientY > box.top + box.height / 2;
                  if (from < i ? below : !below) setOrder(moveTo(order, from, i));
                }}
                onDrop={(e) => e.preventDefault()}
                onDragEnd={() => setDragged(null)}
              >
                <span className="plan-n">{i + 1}</span>
                <span className="grow">
                  <span className="name">{x.title}</span>
                  <span className="meta">{rangeLabel(x, lang)}</span>
                </span>
                <button
                  className="icon-btn"
                  aria-label={`${t("moveUp")}: ${x.title}`}
                  disabled={i === 0}
                  onClick={() => setOrder(moveItem(order, i, -1))}
                >
                  <Icon name="arrowUp" size={18} />
                </button>
                <button
                  className="icon-btn"
                  aria-label={`${t("moveDown")}: ${x.title}`}
                  disabled={i === order.length - 1}
                  onClick={() => setOrder(moveItem(order, i, 1))}
                >
                  <Icon name="arrowDown" size={18} />
                </button>
              </li>
            ))}
          </ol>
          <div className="plan-bar">
            <button className="btn ghost" onClick={() => setStep(1)}>
              {t("planBack")}
            </button>
            <button className="btn" onClick={start}>
              {t("planStart")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
