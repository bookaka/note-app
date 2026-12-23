/** One task in a list (P14): the tick, the title, and a line of time, reminder, repeat and source. */
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { router } from "expo-router";
import { scheduleOnRN } from "react-native-worklets";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "./text";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { addDays, isDoneOn, rangeLabel } from "../tasks/dates";
import { relativeDay } from "../tasks/format";
import { completeTask } from "../tasks/link";
import type { Task } from "../tasks/model";
import { useStore, useStoreQuery, useT } from "../store/provider";
import { MenuSheet } from "../components/menu-sheet";
import { SetTimeSheet } from "./set-time-sheet";
import { Icon } from "./icon";
import { Check } from "./kit";
import { usePalette } from "./theme";
import { useToast } from "./toast";

export function remindText(t: ReturnType<typeof useT>["t"], min: number): string {
  if (min === 0) return t("remindAtStart");
  if (min % 1440 === 0) return t("remindDays", { n: min / 1440 });
  if (min % 60 === 0) return t("remindHours", { n: min / 60 });
  return t("remindMinutes", { n: min });
}

export function TaskRow({
  task,
  today,
  now = today,
  showDay,
  select,
}: {
  task: Task;
  /** The day the row is shown for (the Calendar shows other days than today). */
  today: string;
  /** The real today, when the row is shown for another day. */
  now?: string;
  showDay?: boolean;
  /** Multi-select: a long press starts it; while it is on, a tap picks or drops the task. */
  select?: { active: boolean; picked: boolean; toggle: () => void };
}) {
  const p = usePalette();
  const store = useStore();
  const { t, lang } = useT();
  const toast = useToast();
  const steps = useStoreQuery((s) => s.subtasksOf(task.id));
  const stepsDone = steps.filter((s) => s.doneDay !== null).length;
  const done = isDoneOn(task, today);
  // The title settles to a muted look when the task is done instead of switching at once.
  const doneAnim = useSharedValue(done ? 1 : 0);
  useEffect(() => {
    doneAnim.value = withTiming(done ? 1 : 0, { duration: 320 });
  }, [done, doneAnim]);
  const titleFade = useAnimatedStyle(() => ({ opacity: 1 - 0.35 * doneAnim.value }));
  const overdue = task.repeat === "none" && task.day !== null && task.day < today && !done;
  const noteTitle = useStoreQuery((s) => (task.noteId ? s.getNote(task.noteId)?.title : undefined));
  const time = rangeLabel(task, lang);
  const day = task.day !== null && (showDay || overdue) ? relativeDay(lang, task.day, today) : "";
  const when = [day, time].filter(Boolean).join(", ");
  // The row never moves: a drag to the left slides the delete button in from the right edge.
  // To the right the "done" panel slides in from the left edge (let go past the middle to apply
  // it); to the left, "tomorrow" (a task that does not repeat) and delete slide in from the right.
  const canPostpone = task.repeat === "none" && task.day !== addDays(now, 1);
  const leftWidth = canPostpone ? ACTION_WIDTH * 2 : ACTION_WIDTH;
  const open = useSharedValue(0);
  const start = useSharedValue(0);
  const slide = useAnimatedStyle(() => ({
    transform: [{ translateX: leftWidth + Math.min(0, open.value) }],
  }));
  const slideDone = useAnimatedStyle(() => ({
    transform: [{ translateX: -DONE_WIDTH + Math.max(0, open.value) }],
  }));
  const toggleDone = () => completeTask(store, task, !done, task.repeat === "none" ? now : today);
  const postpone = () => {
    const before = task.day;
    store.updateTask(task.id, { day: addDays(now, 1) });
    open.value = withTiming(0, { duration: 160 });
    toast({
      message: t("movedToTomorrow", { n: 1 }),
      actionLabel: t("undo"),
      onAction: () => store.updateTask(task.id, { day: before }),
    });
  };
  const remove = () => {
    const steps = store.subtasksOf(task.id);
    store.deleteTask(task.id);
    toast({
      message: t("taskDeleted"),
      actionLabel: t("undo"),
      onAction: () => {
        store.restoreTask(task);
        for (const s of steps) store.restoreTask(s);
      },
    });
  };
  // The swipe buttons are out of the way for a screen reader and the keyboard; the same three
  // things are the row's own actions (TalkBack's actions menu, Switch Access).
  const actions = [
    { name: "complete", label: done ? t("actionUndone") : t("actionDone") },
    ...(canPostpone ? [{ name: "tomorrow", label: t("moveToTomorrow") }] : []),
    { name: "delete", label: t("deleteTask") },
  ];
  const pan = Gesture.Pan()
    .activeOffsetX([-12, 12])
    .failOffsetY([-14, 14])
    .onBegin(() => {
      start.value = open.value;
    })
    .onUpdate((e) => {
      open.value = Math.min(DONE_WIDTH, Math.max(-leftWidth, start.value + e.translationX));
    })
    .onEnd(() => {
      if (open.value > DONE_WIDTH * 0.6) scheduleOnRN(toggleDone);
      open.value = withTiming(open.value < -leftWidth / 2 ? -leftWidth : 0, { duration: 160 });
    });
  // A long press starts multi-select (a gesture of its own: the Pan above would swallow it).
  const [menu, setMenu] = useState(false);
  const [timeOpen, setTimeOpen] = useState(false);
  const openMenu = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
    // while selecting, a long press keeps its old meaning: it picks the task
    if (select?.active) select.toggle();
    else setMenu(true);
  };
  const startSelect = () => {
    if (select && !select.active) {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
      select.toggle();
    }
  };
  const hold = Gesture.LongPress()
    .minDuration(380)
    .maxDistance(12)
    .onStart(() => scheduleOnRN(openMenu));
  const source = noteTitle !== undefined ? noteTitle || t("untitled") : task.list;

  return (
    <>
      <GestureDetector gesture={Gesture.Simultaneous(pan, hold)}>
        <View style={{ overflow: "hidden", backgroundColor: p.surface }}>
          <Pressable
            onPress={() => {
              if (select?.active) select.toggle();
              else if (open.value < 0) open.value = withTiming(0, { duration: 160 });
              else router.push(`/task/${task.id}`);
            }}
            accessibilityRole="button"
            accessibilityLabel={task.title}
            accessibilityActions={actions}
            onAccessibilityAction={(e) => {
              const name = e.nativeEvent.actionName;
              if (name === "complete") toggleDone();
              else if (name === "tomorrow") postpone();
              else if (name === "delete") remove();
            }}
            style={styles.row}
          >
            <Check
              done={select?.active ? select.picked : done}
              tone={overdue ? "danger" : task.startMin !== null ? "accent" : undefined}
              label={task.title}
              onPress={() =>
                select?.active ? select.toggle() : completeTask(store, task, !done, today)
              }
            />
            <View style={styles.main}>
              <Animated.Text
                style={[
                  titleFade,
                  styles.title,
                  {
                    color: done ? p.textFaint : p.text,
                    textDecorationLine: done ? "line-through" : "none",
                  },
                ]}
                numberOfLines={2}
              >
                {task.title}
              </Animated.Text>
              {(when !== "" ||
                task.remindMin !== null ||
                task.repeat !== "none" ||
                steps.length > 0 ||
                source !== "") && (
                <View style={styles.meta}>
                  {when !== "" && (
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: "600",
                        color: overdue ? p.danger : p.violetText,
                      }}
                    >
                      {when}
                    </Text>
                  )}
                  {task.remindMin !== null && !done && (
                    <View style={styles.inline}>
                      <Icon name="bell" size={11} color={p.textFaint} />
                      <Text style={[styles.faint, { color: p.textFaint }]}>
                        {remindText(t, task.remindMin)}
                      </Text>
                    </View>
                  )}
                  {task.repeat !== "none" && <Icon name="repeat" size={11} color={p.textFaint} />}
                  {steps.length > 0 && (
                    <View style={styles.inline}>
                      <Icon name="check-square" size={11} color={p.textFaint} />
                      <Text style={[styles.faint, { color: p.textFaint }]}>
                        {stepsDone}/{steps.length}
                      </Text>
                    </View>
                  )}
                  {source !== "" && (
                    <View style={styles.inline}>
                      {noteTitle !== undefined && (
                        <Icon name="file-text" size={11} color={p.textFaint} />
                      )}
                      <Text style={[styles.faint, { color: p.textFaint }]} numberOfLines={1}>
                        {source}
                      </Text>
                    </View>
                  )}
                </View>
              )}
            </View>
            {task.priority && !done && <Icon name="flag" size={14} color={p.danger} />}
          </Pressable>
          <Animated.View
            pointerEvents="none"
            style={[styles.doneAction, { backgroundColor: p.pink }, slideDone]}
          >
            <Icon name={done ? "rotate-ccw" : "check"} size={22} color="#121016" />
          </Animated.View>
          <Animated.View
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
            style={[styles.action, { width: leftWidth, flexDirection: "row" }, slide]}
          >
            {canPostpone && (
              <Pressable
                onPress={postpone}
                focusable={false}
                accessibilityRole="button"
                accessibilityLabel={t("moveToTomorrow")}
                style={[styles.actionPress, { backgroundColor: "#6D28D9" }]}
              >
                <Icon name="sunrise" size={22} color="#FFFFFF" />
              </Pressable>
            )}
            <Pressable
              onPress={remove}
              focusable={false}
              accessibilityRole="button"
              accessibilityLabel={t("deleteTask")}
              style={[styles.actionPress, { backgroundColor: p.danger }]}
            >
              <Icon name="trash-2" size={22} color={p.onAccent} />
            </Pressable>
          </Animated.View>
        </View>
      </GestureDetector>
      {timeOpen && <SetTimeSheet task={task} today={today} onClose={() => setTimeOpen(false)} />}
      <MenuSheet
        visible={menu}
        title={task.title}
        onClose={() => setMenu(false)}
        actions={[
          ...(!done
            ? [
                {
                  label: `${t("webFocusTitle")} · ${t("focusMinutes", { n: 25 })}`,
                  icon: "clock" as const,
                  onPress: () =>
                    router.push({ pathname: "/focus", params: { id: task.id, minutes: "25" } }),
                },
                {
                  label: `${t("webFocusTitle")} · ${t("focusMinutes", { n: 50 })}`,
                  icon: "clock" as const,
                  onPress: () =>
                    router.push({ pathname: "/focus", params: { id: task.id, minutes: "50" } }),
                },
              ]
            : []),
          ...(!done && task.parentId === null
            ? [{ label: t("setTime"), icon: "clock" as const, onPress: () => setTimeOpen(true) }]
            : []),
          ...(canPostpone ? [{ label: t("moveToTomorrow"), onPress: postpone }] : []),
          { label: t("taskDetails"), onPress: () => router.push(`/task/${task.id}`) },
          ...(select ? [{ label: t("selecting"), onPress: startSelect }] : []),
          { label: t("deleteTask"), onPress: remove, destructive: true },
        ]}
      />
    </>
  );
}

const ACTION_WIDTH = 64;
const DONE_WIDTH = 96;

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  main: { flex: 1, gap: 3 },
  title: { fontSize: 15, fontWeight: "500" },
  meta: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  inline: { flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1 },
  faint: { fontSize: 12 },
  action: { position: "absolute", top: 0, bottom: 0, right: 0, width: ACTION_WIDTH },
  doneAction: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    width: DONE_WIDTH,
    alignItems: "flex-start",
    justifyContent: "center",
    paddingLeft: 28,
  },
  actionPress: { flex: 1, alignItems: "center", justifyContent: "center" },
});
