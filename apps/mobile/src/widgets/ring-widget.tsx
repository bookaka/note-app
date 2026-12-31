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
import { FlexWidget, OverlapWidget, SvgWidget, TextWidget } from "react-native-android-widget";
import type { WidgetLabels, WidgetSnapshot, WidgetTask } from "../widget-data";
import { dayLine, listRows, ringLayout } from "./ring-layout";
import { ringSvg } from "./ring-svg";
import { widgetLight, type WidgetPalette } from "./palette";
import { AddButton, Card, CheckCircle } from "./parts";
import { CHECK_TASK_ACTION } from "./todo-widget";

export const RING_WIDGET_NAME = "TodayRing";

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
  p: WidgetPalette;
}

function dayOf(snapshot: WidgetSnapshot | null, p: WidgetPalette): Day {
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
    p,
  };
}

/** Title (and a second line) on the left, the + button on the right. */
function Header({
  p,
  title,
  sub,
  small,
}: {
  p: WidgetPalette;
  title: string;
  sub?: string;
  small?: boolean;
}) {
  return (
    <FlexWidget style={{ flexDirection: "row", alignItems: "center", width: "match_parent" }}>
      <FlexWidget style={{ flex: 1, flexDirection: "column" }}>
        <TextWidget text={title} style={{ fontSize: 16, fontWeight: "700", color: p.text }} />
        {sub !== undefined && !small && (
          <TextWidget text={sub} maxLines={1} style={{ fontSize: 12, color: p.muted }} />
        )}
      </FlexWidget>
      <AddButton p={p} size={small ? 28 : 32} />
    </FlexWidget>
  );
}

/** The ring with "done/total" in it (a tick when everything is done, a dash when empty). */
function Ring({ day, size }: { day: Day; size: number }) {
  // A flex column would put the text under the ring, outside its box, where it is clipped; the
  // overlap widget stacks the text on top of the ring instead.
  return (
    <OverlapWidget style={{ width: size, height: size }}>
      <SvgWidget svg={ringSvg(day.done, day.total, day.p)} style={{ width: size, height: size }} />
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
            style={{ fontSize: size >= 72 ? 17 : 14, fontWeight: "700", color: day.p.text }}
          />
        )}
        {day.state === "empty" && (
          <TextWidget text="—" style={{ fontSize: 18, color: day.p.muted }} />
        )}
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
          style={{ fontSize: 30, fontWeight: "700", color: day.p.text }}
        />
        <TextWidget text={day.t.left} maxLines={1} style={{ fontSize: 12, color: day.p.muted }} />
      </FlexWidget>
    );
  }
  if (day.state === "done") {
    return (
      <FlexWidget style={{ flexDirection: "column" }}>
        <TextWidget
          text={day.t.allDone}
          style={{ fontSize: 16, fontWeight: "700", color: day.p.text }}
        />
        <TextWidget
          text={day.t.tasksToday.replace("{count}", String(day.total))}
          maxLines={1}
          style={{ fontSize: 12, color: day.p.muted }}
        />
      </FlexWidget>
    );
  }
  return <TextWidget text={day.t.none} maxLines={2} style={{ fontSize: 13, color: day.p.text }} />;
}

/** A task: its circle marks it done, the rest opens it. */
function TaskRow({
  task,
  top,
  tight,
  p,
}: {
  task: WidgetTask;
  top: number;
  tight?: boolean;
  p: WidgetPalette;
}) {
  return (
    <FlexWidget
      style={{
        flexDirection: "row",
        alignItems: "center",
        width: "match_parent",
        marginTop: top,
        paddingVertical: tight ? 0 : 2,
        paddingRight: 8,
        borderRadius: 14,
        backgroundColor: task.late ? p.rowLate : p.row,
      }}
    >
      <CheckCircle
        color={task.late ? p.danger : p.pink}
        clickAction={CHECK_TASK_ACTION}
        clickActionData={{ taskId: task.id }}
      />
      <FlexWidget
        style={{ flexDirection: "column", flex: 1 }}
        clickAction="OPEN_URI"
        clickActionData={{ uri: `calmnote://task/${task.id}` }}
      >
        <TextWidget
          text={task.title}
          maxLines={1}
          truncate="END"
          style={{ fontSize: 14, color: p.text }}
        />
        {task.time !== "" && (
          <TextWidget
            text={task.time}
            maxLines={1}
            style={{ fontSize: 12, color: task.late ? p.danger : p.violet }}
          />
        )}
      </FlexWidget>
    </FlexWidget>
  );
}

/** Under the ring: the next task, a calm line when all is done, or the add button when empty. */
function Next({ day, top, tight }: { day: Day; top: number; tight?: boolean }) {
  const first = day.tasks[0];
  if (day.state === "open" && first)
    return <TaskRow task={first} top={top} tight={tight} p={day.p} />;
  if (day.state === "done") {
    return (
      <FlexWidget
        style={{
          width: "match_parent",
          marginTop: top,
          padding: tight ? 8 : 12,
          borderRadius: 14,
          backgroundColor: day.p.row,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <TextWidget text={day.t.calm} maxLines={1} style={{ fontSize: 13, color: day.p.muted }} />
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
          borderRadius: 14,
          backgroundColor: day.p.ink,
          alignItems: "center",
          justifyContent: "center",
        }}
        clickAction="OPEN_URI"
        clickActionData={{ uri: "calmnote://quick-add" }}
      >
        <TextWidget
          text={`+ ${day.t.add}`}
          style={{ fontSize: 14, fontWeight: "700", color: day.p.onInk }}
        />
      </FlexWidget>
    );
  }
  return null;
}

export function RingWidget({
  snapshot,
  size,
  p = widgetLight,
}: {
  snapshot: WidgetSnapshot | null;
  size?: RingSize;
  p?: WidgetPalette;
}) {
  const day = dayOf(snapshot, p);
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
      <Card p={day.p} row>
        <Ring day={day} size={ring} />
        <FlexWidget style={{ flex: 1, flexDirection: "column", paddingLeft: 12 }}>
          <Header p={day.p} title={day.t.today} sub={sub} />
          <Next day={day} top={6} tight={(h ?? 120) < 130} />
        </FlexWidget>
      </Card>
    );
  }

  if (layout === "list") {
    const shown = listRows(h, day.tasks.length);
    const rest = day.open - shown;
    return (
      <Card p={day.p}>
        <Header p={day.p} title={day.t.today} sub={day.date} />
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
          day.tasks
            .slice(0, shown)
            .map((task) => <TaskRow key={task.id} task={task} top={6} p={day.p} />)
        ) : (
          <Next day={day} top={8} />
        )}
        {day.state === "open" && rest > 0 && (
          <TextWidget
            text={day.t.more.replace("{count}", String(rest))}
            style={{ fontSize: 12, color: day.p.muted, marginTop: 6 }}
          />
        )}
      </Card>
    );
  }

  // compact: shorter than ~170 dp drops the date and shrinks the ring so everything still fits
  const tight = h !== undefined && h < 170;
  const showNext = h === undefined || h >= 135;
  return (
    <Card p={day.p}>
      <Header p={day.p} title={day.t.today} sub={day.date} small={tight} />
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
