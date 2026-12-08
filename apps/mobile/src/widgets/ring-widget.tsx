/**
 * The Today widget: how far today is, and what is next. It reads the same snapshot as the list
 * widget and draws three layouts by the size the launcher gives it (see ring-layout.ts):
 *   compact (2x2): header, ring with the count, the next task;
 *   wide (4x2):    ring on the left, header / count / next task on the right;
 *   list (tall):   header, ring with the count, then as many tasks as fit.
 * The circle before a task marks it done from the widget (the same tap as the list widget); the +
 * opens the quick add; the rest of the card opens the app. Four states: open tasks, late tasks (red
 * only for those), all done (a full ring with a tick) and nothing planned (a dashed ring).
 */
import type { ReactNode } from "react";
import { FlexWidget, OverlapWidget, SvgWidget, TextWidget } from "react-native-android-widget";
import type { WidgetLabels, WidgetSnapshot, WidgetTask } from "../widget-data";
import { dayLine, listRows, ringLayout } from "./ring-layout";
import { ringSvg } from "./ring-svg";
import { CHECK_TASK_ACTION } from "./todo-widget";

export const RING_WIDGET_NAME = "TodayRing";

const INK = "#121016";
const PINK = "#ff5c93";
const MUTED = "#6b6577";
const PURPLE = "#6d28d9";
const RED = "#c42b38";
const SOFT = "#faf8fc";
const SOFT_LATE = "#fdf1f2";

export interface RingSize {
  width?: number;
  height?: number;
}

const EN = {
  today: "Today",
  left: "to do",
  allDone: "All done",
  tasksToday: "{count} done today",
  calm: "A calm day.",
  none: "Nothing planned",
  add: "Add a task",
  more: "{count} more",
};

type Text = typeof EN;

function texts(l: WidgetLabels | undefined): Text {
  return {
    today: l?.today ?? EN.today,
    left: l?.left ?? EN.left,
    allDone: l?.allDone ?? EN.allDone,
    tasksToday: l?.tasksToday ?? EN.tasksToday,
    calm: l?.calm ?? EN.calm,
    none: l?.none ?? EN.none,
    add: l?.add ?? EN.add,
    more: l?.more ?? EN.more,
  };
}

interface Day {
  state: "open" | "done" | "empty";
  open: number;
  done: number;
  total: number;
  tasks: WidgetTask[];
  t: Text;
  date: string;
}

function dayOf(snapshot: WidgetSnapshot | null): Day {
  const tasks = snapshot?.tasks ?? [];
  const open = snapshot?.tasksOpen ?? tasks.length;
  const done = snapshot?.tasksDone ?? 0;
  const total = open + done;
  return {
    state: total === 0 ? "empty" : open === 0 ? "done" : "open",
    open,
    done,
    total,
    tasks,
    t: texts(snapshot?.labels),
    date: dayLine(Date.now(), snapshot?.labels.lang ?? "en"),
  };
}

/** Title (and a second line) on the left, the + button on the right. */
function Header({ title, sub, small }: { title: string; sub?: string; small?: boolean }) {
  return (
    <FlexWidget style={{ flexDirection: "row", alignItems: "center", width: "match_parent" }}>
      <FlexWidget style={{ flex: 1, flexDirection: "column" }}>
        <TextWidget text={title} style={{ fontSize: 15, fontWeight: "700", color: INK }} />
        {sub !== undefined && !small && (
          <TextWidget text={sub} maxLines={1} style={{ fontSize: 11, color: MUTED }} />
        )}
      </FlexWidget>
      <FlexWidget
        style={{
          width: 30,
          height: 30,
          borderRadius: 15,
          backgroundColor: PINK,
          borderWidth: 2,
          borderColor: INK,
          alignItems: "center",
          justifyContent: "center",
        }}
        clickAction="OPEN_URI"
        clickActionData={{ uri: "calmnote://quick-add" }}
      >
        <TextWidget text="+" style={{ fontSize: 17, fontWeight: "700", color: INK }} />
      </FlexWidget>
    </FlexWidget>
  );
}

/** The ring with "done/total" in it (a tick when everything is done, a dash when empty). */
function Ring({ day, size }: { day: Day; size: number }) {
  // A flex column would put the text under the ring, outside its box, where it is clipped; the
  // overlap widget stacks the text on top of the ring instead.
  return (
    <OverlapWidget style={{ width: size, height: size }}>
      <SvgWidget svg={ringSvg(day.done, day.total)} style={{ width: size, height: size }} />
      <FlexWidget
        style={{
          width: "match_parent",
          height: "match_parent",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {day.state === "open" && (
          <TextWidget
            text={`${day.done}/${day.total}`}
            style={{ fontSize: size >= 72 ? 17 : 14, fontWeight: "700", color: INK }}
          />
        )}
        {day.state === "empty" && <TextWidget text="—" style={{ fontSize: 18, color: MUTED }} />}
      </FlexWidget>
    </OverlapWidget>
  );
}

/** The big number and what it counts (or the done / empty message). */
function Count({ day }: { day: Day }) {
  if (day.state === "open") {
    return (
      <FlexWidget style={{ flexDirection: "column" }}>
        <TextWidget
          text={String(day.open)}
          style={{ fontSize: 30, fontWeight: "700", color: INK }}
        />
        <TextWidget text={day.t.left} maxLines={1} style={{ fontSize: 11, color: MUTED }} />
      </FlexWidget>
    );
  }
  if (day.state === "done") {
    return (
      <FlexWidget style={{ flexDirection: "column" }}>
        <TextWidget text={day.t.allDone} style={{ fontSize: 16, fontWeight: "700", color: INK }} />
        <TextWidget
          text={day.t.tasksToday.replace("{count}", String(day.total))}
          maxLines={1}
          style={{ fontSize: 11, color: MUTED }}
        />
      </FlexWidget>
    );
  }
  return <TextWidget text={day.t.none} maxLines={2} style={{ fontSize: 13, color: INK }} />;
}

/** A task: its circle marks it done, the rest opens it. */
function TaskRow({ task, top, tight }: { task: WidgetTask; top: number; tight?: boolean }) {
  return (
    <FlexWidget
      style={{
        flexDirection: "row",
        alignItems: "center",
        width: "match_parent",
        marginTop: top,
        padding: tight ? 7 : 10,
        borderRadius: 16,
        backgroundColor: task.late ? SOFT_LATE : SOFT,
      }}
    >
      <TextWidget
        text="○"
        style={{ fontSize: 20, color: task.late ? RED : "#c2185b", paddingRight: 8 }}
        clickAction={CHECK_TASK_ACTION}
        clickActionData={{ taskId: task.id }}
      />
      <FlexWidget
        style={{ flexDirection: "column", flex: 1 }}
        clickAction="OPEN_URI"
        clickActionData={{ uri: `calmnote://task/${task.id}` }}
      >
        <TextWidget text={task.title} maxLines={1} style={{ fontSize: 13, color: INK }} />
        {task.time !== "" && (
          <TextWidget
            text={task.time}
            maxLines={1}
            style={{ fontSize: 11, color: task.late ? RED : PURPLE }}
          />
        )}
      </FlexWidget>
    </FlexWidget>
  );
}

/** Under the ring: the next task, a calm line when all is done, or the add button when empty. */
function Next({ day, top, tight }: { day: Day; top: number; tight?: boolean }) {
  const first = day.tasks[0];
  if (day.state === "open" && first) return <TaskRow task={first} top={top} tight={tight} />;
  if (day.state === "done") {
    return (
      <FlexWidget
        style={{
          width: "match_parent",
          marginTop: top,
          padding: tight ? 8 : 12,
          borderRadius: 16,
          backgroundColor: SOFT,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <TextWidget text={day.t.calm} maxLines={1} style={{ fontSize: 13, color: MUTED }} />
      </FlexWidget>
    );
  }
  if (day.state === "empty") {
    return (
      <FlexWidget
        style={{
          width: "match_parent",
          marginTop: top,
          padding: tight ? 7 : 10,
          borderRadius: 20,
          backgroundColor: PINK,
          borderWidth: 2,
          borderColor: INK,
          alignItems: "center",
          justifyContent: "center",
        }}
        clickAction="OPEN_URI"
        clickActionData={{ uri: "calmnote://quick-add" }}
      >
        <TextWidget
          text={`+ ${day.t.add}`}
          style={{ fontSize: 13, fontWeight: "700", color: INK }}
        />
      </FlexWidget>
    );
  }
  return null;
}

function Card({ children, row }: { children: ReactNode; row?: boolean }) {
  return (
    <FlexWidget
      style={{
        height: "match_parent",
        width: "match_parent",
        backgroundColor: "#ffffff",
        borderRadius: 24,
        borderWidth: 2,
        borderColor: INK,
        padding: 12,
        flexDirection: row ? "row" : "column",
        alignItems: row ? "center" : undefined,
      }}
      clickAction="OPEN_APP"
    >
      {children}
    </FlexWidget>
  );
}

export function RingWidget({
  snapshot,
  size,
}: {
  snapshot: WidgetSnapshot | null;
  size?: RingSize;
}) {
  const day = dayOf(snapshot);
  const layout = ringLayout(size?.width, size?.height);
  const h = size?.height;

  if (layout === "wide") {
    // ring on the left; on the right the header with the count as its second line, then the next
    const sub =
      day.state === "open"
        ? `${day.open} ${day.t.left}`
        : day.state === "done"
          ? day.t.tasksToday.replace("{count}", String(day.total))
          : day.t.none;
    const ring = Math.min(84, Math.max(56, (h ?? 120) - 28));
    return (
      <Card row>
        <Ring day={day} size={ring} />
        <FlexWidget style={{ flex: 1, flexDirection: "column", paddingLeft: 12 }}>
          <Header title={day.t.today} sub={sub} />
          <Next day={day} top={6} tight={(h ?? 120) < 130} />
        </FlexWidget>
      </Card>
    );
  }

  if (layout === "list") {
    const shown = listRows(h, day.tasks.length);
    const rest = day.open - shown;
    return (
      <Card>
        <Header title={day.t.today} sub={day.date} />
        <FlexWidget
          style={{
            flexDirection: "row",
            alignItems: "center",
            width: "match_parent",
            marginTop: 8,
          }}
        >
          <Ring day={day} size={64} />
          <FlexWidget style={{ flex: 1, paddingLeft: 14 }}>
            <Count day={day} />
          </FlexWidget>
        </FlexWidget>
        {day.state === "open" ? (
          day.tasks.slice(0, shown).map((task) => <TaskRow key={task.id} task={task} top={6} />)
        ) : (
          <Next day={day} top={8} />
        )}
        {day.state === "open" && rest > 0 && (
          <TextWidget
            text={day.t.more.replace("{count}", String(rest))}
            style={{ fontSize: 12, color: MUTED, marginTop: 6 }}
          />
        )}
      </Card>
    );
  }

  // compact: shorter than ~170 dp drops the date and shrinks the ring so everything still fits
  const tight = h !== undefined && h < 170;
  const showNext = h === undefined || h >= 135;
  return (
    <Card>
      <Header title={day.t.today} sub={day.date} small={tight} />
      <FlexWidget
        style={{ flexDirection: "row", alignItems: "center", width: "match_parent", marginTop: 6 }}
      >
        <Ring day={day} size={tight ? 52 : 64} />
        <FlexWidget style={{ flex: 1, paddingLeft: 12 }}>
          <Count day={day} />
        </FlexWidget>
      </FlexWidget>
      {showNext && <Next day={day} top={6} tight={tight} />}
    </Card>
  );
}
