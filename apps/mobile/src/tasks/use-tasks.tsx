/** Hooks that give screens the tasks and "today" (P14). */
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { useStoreQuery, useT } from "../store/provider";
import { minutesOf, toDay } from "./dates";
import { effectiveTasks } from "./link";
import type { Task } from "./model";

/** Today as "YYYY-MM-DD", and the minute of the day; both refresh while the app is open. */
export function useClock(): { today: string; nowMin: number; lang: "vi" | "en" } {
  const { lang } = useT();
  const read = () => {
    const d = new Date();
    return { today: toDay(d), nowMin: minutesOf(d) };
  };
  const [clock, setClock] = useState(read);
  useEffect(() => {
    const tick = () =>
      setClock((c) => {
        const n = read();
        return n.today === c.today && n.nowMin === c.nowMin ? c : n;
      });
    const id = setInterval(tick, 30_000);
    const sub = AppState.addEventListener("change", (s) => s === "active" && tick());
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, []);
  return { ...clock, lang };
}

/** All tasks of this account, with linked ones taking their done state from the note. */
export function useTasks(): { tasks: Task[]; today: string; nowMin: number } {
  const { today, nowMin } = useClock();
  const tasks = useStoreQuery((s) => effectiveTasks(s, s.listTasks(), today));
  return { tasks, today, nowMin };
}
