/**
 * Checklist (P14): the day's tasks and the ones coming up, from every note and from quick add.
 * Today's list is grouped as overdue, anytime, morning, afternoon, evening and done; a thin bar
 * shows how much of today is finished.
 */
import { router } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "../../src/ui/text";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GettingStartedCard } from "../../src/components/getting-started-card";
import { useSession } from "../../src/sync/provider";
import { addDays, timeLabel } from "../../src/tasks/dates";
import { longDate, relativeDay, startsIn } from "../../src/tasks/format";
import {
  counts as countTasks,
  type Filter,
  type Group,
  nextToday,
  noDateGroups,
  progress,
  todayGroups,
  upcomingGroups,
} from "../../src/tasks/groups";
import { completeTask } from "../../src/tasks/link";
import type { Task } from "../../src/tasks/model";
import { useTasks } from "../../src/tasks/use-tasks";
import { useStore, useStoreQuery, useT } from "../../src/store/provider";
import { planChoices, shouldAutoPlan } from "../../src/tasks/plan";
import {
  Card,
  Chip,
  Divider,
  GlassButton,
  Screen,
  Segmented,
  SectionLabel,
  Title,
} from "../../src/ui/kit";
import { BAR_SPACE } from "../../src/ui/tab-bar";
import { TaskRow } from "../../src/ui/task-row";
import { Icon } from "../../src/ui/icon";
import { Appear, pressable } from "../../src/ui/motion";
import { usePullRefresh } from "../../src/ui/pull-refresh";
import { usePalette } from "../../src/ui/theme";
import { usePickWhen } from "../../src/ui/pick-when";
import { FocusPill } from "../../src/ui/focus-pill";
import { useToast } from "../../src/ui/toast";
import * as Haptics from "expo-haptics";
import Animated, {
  useAnimatedProps,
  ZoomIn,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";

/** "Good morning", by the hour. */
function greeting(t: (key: "greetMorning" | "greetAfternoon" | "greetEvening") => string): string {
  const h = new Date().getHours();
  return t(h < 12 ? "greetMorning" : h < 18 ? "greetAfternoon" : "greetEvening");
}

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

const RING = 64;
const RING_W = 7;
const RING_R = (RING - RING_W) / 2;

export default function ChecklistScreen() {
  const p = usePalette();
  const refresh = usePullRefresh();
  const { t, lang } = useT();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const { tasks: allTasks, today, nowMin } = useTasks();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const selecting = picked.size > 0;
  const toggle = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const [listFilter, setListFilter] = useState<string | null>(null);
  const lists = useMemo(
    () => [...new Set(allTasks.map((x) => x.list).filter(Boolean))].sort(),
    [allTasks],
  );
  // a list that no longer exists stops filtering
  const activeList = listFilter !== null && lists.includes(listFilter) ? listFilter : null;
  const tasks = useMemo(
    () => (activeList === null ? allTasks : allTasks.filter((x) => x.list === activeList)),
    [allTasks, activeList],
  );
  const { state, email } = useSession();
  const when = usePickWhen();
  // the card of tasks from earlier can be folded away until tomorrow
  const earlierHidden = useStoreQuery((s) => s.getSetting("earlierHidden")) === today;
  const toast = useToast();
  const [filter, setFilter] = useState<Filter>("today");

  const groups: Group[] = useMemo(
    () =>
      filter === "today"
        ? todayGroups(tasks, today)
        : filter === "upcoming"
          ? upcomingGroups(tasks, today)
          : noDateGroups(tasks),
    [tasks, today, filter],
  );
  const counts = useMemo(() => countTasks(tasks, today), [tasks, today]);
  const prog = progress(tasks, today);
  // The first time the Checklist is seen on a day, the plan opens by itself (once; Settings turns it off).
  const autoPlan = useStoreQuery((s) => s.getSetting("planAuto"));
  const lastPlanned = useStoreQuery((s) => s.getSetting("lastPlanned"));
  const choices = planChoices(allTasks, today);
  useEffect(() => {
    const now = new Date();
    if (
      shouldAutoPlan({
        setting: autoPlan,
        lastPlanned,
        today,
        nowMin: now.getHours() * 60 + now.getMinutes(),
        choices,
      })
    ) {
      store.setSetting("lastPlanned", today);
      router.push("/plan");
    }
    // when the Checklist is first seen on a day; not when tasks are added later
  }, [today, autoPlan, lastPlanned]);
  // Everything done: the rest card pops in with a small haptic, once per day.
  const celebrated = useStoreQuery((s) => s.getSetting("celebrated"));
  const allDone = filter === "today" && prog.total > 0 && prog.done === prog.total;
  const firstCelebration = allDone && celebrated !== today;
  useEffect(() => {
    if (!firstCelebration) return;
    store.setSetting("celebrated", today);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
  }, [firstCelebration, today, store]);
  const [showAllDone, setShowAllDone] = useState(false);
  const next = nextToday(tasks, today, nowMin);
  const wait = startsIn((next?.startMin ?? nowMin) - nowMin);
  const fraction = prog.total === 0 ? 0 : prog.done / prog.total;
  // The ring fills smoothly when a task is done.
  const ringValue = useSharedValue(fraction);
  useEffect(() => {
    ringValue.value = withTiming(fraction, { duration: 600 });
  }, [fraction, ringValue]);
  // Finishing the day gives the ring a small pulse and a tap of haptics.
  const pulse = useSharedValue(1);
  const wasFull = useRef(fraction === 1);
  useEffect(() => {
    const full = fraction === 1 && prog.total > 0;
    if (full && !wasFull.current) {
      pulse.value = withSequence(
        withTiming(1.14, { duration: 200 }),
        withSpring(1, { damping: 8 }),
      );
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => undefined,
      );
    }
    wasFull.current = full;
  }, [fraction, prog.total, pulse]);
  const pulseStyle = useAnimatedStyle(() => ({ transform: [{ scale: pulse.value }] }));
  const ringProps = useAnimatedProps(() => ({
    strokeDashoffset: 2 * Math.PI * RING_R * (1 - ringValue.value),
  }));

  const groupLabel = (g: Group): string => {
    if (g.key.startsWith("day:")) return relativeDay(lang, g.key.slice(4), today);
    const labels = {
      overdue: t("groupOverdue"),
      anytime: t("groupAnytime"),
      morning: t("groupMorning"),
      afternoon: t("groupAfternoon"),
      evening: t("groupEvening"),
      done: t("groupDone"),
      nodate: t("groupNoDate"),
    } as const;
    return labels[g.key as keyof typeof labels];
  };

  // From 18:00, what is still open today can move to tomorrow in one tap (and back with Undo).
  const evening = filter === "today" && nowMin >= 18 * 60;
  const unfinished = useMemo(
    () =>
      todayGroups(tasks, today)
        .filter((g) => g.key !== "overdue" && g.key !== "done")
        .flatMap((g) => g.tasks)
        .filter((x) => x.repeat === "none"),
    [tasks, today],
  );
  const pickedTasks = () => allTasks.filter((x) => picked.has(x.id));
  const doneAll = () => {
    const list = pickedTasks();
    for (const x of list) completeTask(store, x, true, today);
    setPicked(new Set());
    toast({
      message: t("markedDone", { n: list.length }),
      actionLabel: t("undo"),
      onAction: () => {
        for (const x of list) completeTask(store, x, false, today);
      },
    });
  };
  /** Moves tasks to a day; the message offers Undo, which puts each one back on its own day. */
  const moveAll = (list: Task[], day: string, key: "movedToTomorrow" | "movedToToday") => {
    const before = list.map((x) => ({ id: x.id, day: x.day }));
    for (const b of before) store.updateTask(b.id, { day });
    toast({
      message: t(key, { n: before.length }),
      actionLabel: t("undo"),
      onAction: () => {
        for (const b of before) store.updateTask(b.id, { day: b.day });
      },
    });
  };
  const moveAllTo = (list: Task[], day: string) => {
    const before = list.map((x) => ({ id: x.id, day: x.day }));
    for (const b of before) store.updateTask(b.id, { day });
    toast({
      message: t("movedToDay", { n: before.length, day: relativeDay(lang, day, today) }),
      actionLabel: t("undo"),
      onAction: () => {
        for (const b of before) store.updateTask(b.id, { day: b.day });
      },
    });
  };
  const tomorrowAll = () => {
    moveAll(pickedTasks(), addDays(today, 1), "movedToTomorrow");
    setPicked(new Set());
  };
  const deleteAll = () => {
    const gone = pickedTasks().map((x) => ({ task: x, steps: store.subtasksOf(x.id) }));
    for (const g of gone) store.deleteTask(g.task.id);
    setPicked(new Set());
    toast({
      message: t("tasksDeleted", { n: gone.length }),
      actionLabel: t("undo"),
      onAction: () => {
        for (const g of gone) {
          store.restoreTask(g.task);
          for (const s of g.steps) store.restoreTask(s);
        }
      },
    });
  };
  /** Lets tasks go (they are deleted; Undo brings them and their steps back). */
  const letGo = (list: Task[]) => {
    const gone = list.map((x) => ({ task: x, steps: store.subtasksOf(x.id) }));
    for (const g of gone) store.deleteTask(g.task.id);
    toast({
      message: t("letGone", { n: gone.length }),
      actionLabel: t("undo"),
      onAction: () => {
        for (const g of gone) {
          store.restoreTask(g.task);
          for (const s of g.steps) store.restoreTask(s);
        }
      },
    });
  };
  // With one task picked (and no time on it), the arrows move it up or down among its neighbours.
  const lone = picked.size === 1 ? allTasks.find((x) => picked.has(x.id)) : undefined;
  const neighbours =
    lone && lone.startMin === null
      ? (groups.find((g) => g.tasks.some((x) => x.id === lone.id))?.tasks ?? []).filter(
          (x) => x.startMin === null,
        )
      : [];
  const shift = (by: -1 | 1) => {
    if (!lone) return;
    const ids = neighbours.map((x) => x.id);
    const i = ids.indexOf(lone.id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    store.reorderTasks(ids);
  };
  const moveToTomorrow = () => moveAll(unfinished, addDays(today, 1), "movedToTomorrow");

  const avatar = state !== "signed_out" && email ? email.charAt(0).toUpperCase() : "·";

  return (
    <Screen>
      <ScrollView
        refreshControl={refresh}
        contentContainerStyle={{
          paddingTop: insets.top + 14,
          paddingBottom: BAR_SPACE + 20,
          paddingHorizontal: 20,
          gap: 12,
        }}
        showsVerticalScrollIndicator={false}
      >
        <Appear index={0}>
          {selecting ? (
            <View style={styles.header}>
              <View style={{ gap: 2 }}>
                <Text style={{ fontSize: 13, color: p.textMuted }}>{t("selecting")}</Text>
                <Title>{t("selectedCount", { n: picked.size })}</Title>
              </View>
              <View style={{ flexDirection: "row", gap: 8 }}>
                {neighbours.length > 1 && (
                  <>
                    <GlassButton icon="arrow-up" label={t("moveUp")} onPress={() => shift(-1)} />
                    <GlassButton icon="arrow-down" label={t("moveDown")} onPress={() => shift(1)} />
                  </>
                )}
                <GlassButton icon="check" label={t("actionDone")} onPress={doneAll} />
                <GlassButton icon="sunrise" label={t("moveToTomorrow")} onPress={tomorrowAll} />
                <GlassButton icon="trash-2" label={t("deleteTask")} onPress={deleteAll} />
                <GlassButton icon="x" label={t("cancel")} onPress={() => setPicked(new Set())} />
              </View>
            </View>
          ) : (
            <View style={[styles.header, { alignItems: "center", gap: 10 }]}>
              {filter === "today" && prog.total > 0 && (
                <Animated.View
                  accessibilityRole="progressbar"
                  accessibilityLabel={t("progressToday", { done: prog.done, total: prog.total })}
                  accessibilityValue={{ min: 0, max: prog.total, now: prog.done }}
                  style={[styles.ring, pulseStyle]}
                >
                  <Svg width={RING} height={RING}>
                    <Circle
                      cx={RING / 2}
                      cy={RING / 2}
                      r={RING_R}
                      stroke={p.fill}
                      strokeWidth={RING_W}
                      fill="none"
                    />
                    <AnimatedCircle
                      cx={RING / 2}
                      cy={RING / 2}
                      r={RING_R}
                      stroke={p.pink}
                      strokeWidth={RING_W}
                      strokeLinecap="round"
                      fill="none"
                      animatedProps={ringProps}
                      strokeDasharray={`${2 * Math.PI * RING_R}`}
                      transform={`rotate(-90 ${RING / 2} ${RING / 2})`}
                    />
                  </Svg>
                  {prog.done === prog.total ? (
                    // everything done: the ring turns into a pink tick
                    <View style={styles.ringDone}>
                      <Icon name="check" size={30} color="#121016" />
                    </View>
                  ) : (
                    <Text style={styles.ringText}>
                      {prog.done}/{prog.total}
                    </Text>
                  )}
                </Animated.View>
              )}
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                  style={{ fontSize: 13, fontWeight: "500", color: p.textMuted }}
                >
                  {filter === "today" && prog.total === 0 ? `${greeting(t)} · ` : ""}
                  {longDate(lang, today)}
                </Text>
                <Title>{t("checklistTitle")}</Title>
                {filter === "today" && (
                  <Text style={{ fontSize: 13.5, color: p.textMuted }}>
                    {prog.total - prog.done > 0
                      ? t("leftToday", { n: prog.total - prog.done })
                      : prog.total > 0
                        ? t("allDoneToday")
                        : ""}
                  </Text>
                )}
              </View>
              {prog.total > 0 && (
                <GlassButton
                  icon="bar-chart-2"
                  size={38}
                  label={t("reviewTitle")}
                  onPress={() => router.push("/review")}
                />
              )}
              <GlassButton
                icon="sunrise"
                size={38}
                label={t("planMyDay")}
                onPress={() => router.push("/plan")}
              />
              <GlassButton
                size={38}
                label={t("account")}
                text={avatar}
                onPress={() => router.push("/settings")}
              />
            </View>
          )}
        </Appear>

        {filter === "today" && !selecting && next?.startMin != null && (
          <Appear index={1}>
            <Pressable
              onPress={() => router.push(`/task/${next.id}`)}
              accessibilityRole="button"
              style={pressable([
                styles.nextCard,
                { backgroundColor: p.surface, borderColor: p.hairline },
              ])}
            >
              <View style={[styles.nextIcon, { backgroundColor: p.accentSoft }]}>
                <Icon name="clock" size={21} color={p.accent} />
              </View>
              <View style={{ flex: 1, gap: 1 }}>
                <Text style={{ fontSize: 12, fontWeight: "600", color: p.accent }}>
                  {t("nextUp", { time: timeLabel(next.startMin, lang) })}
                </Text>
                <Text style={{ fontSize: 15.5, fontWeight: "600" }} numberOfLines={1}>
                  {next.title}
                </Text>
                <Text style={{ fontSize: 12.5, color: p.textMuted }}>{t(wait.key, wait.vars)}</Text>
              </View>
              <Icon name="chevron-right" size={18} color={p.textFaint} />
            </Pressable>
          </Appear>
        )}

        <Appear index={2} style={{ marginTop: 4 }}>
          <Segmented
            label={t("filterLabel")}
            value={filter}
            onChange={setFilter}
            options={[
              { value: "today", label: `${t("filterToday")} · ${counts.today}` },
              { value: "upcoming", label: `${t("filterUpcoming")} · ${counts.upcoming}` },
              { value: "nodate", label: `${t("filterNoDate")} · ${counts.nodate}` },
            ]}
          />
        </Appear>

        {lists.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 6 }}
            style={{ flexGrow: 0 }}
          >
            <Chip
              label={t("allLists")}
              selected={activeList === null}
              onPress={() => setListFilter(null)}
            />
            {lists.map((l) => (
              <Chip
                key={l}
                label={l}
                selected={activeList === l}
                onPress={() => setListFilter(l)}
              />
            ))}
          </ScrollView>
        )}

        {evening && unfinished.length > 0 && (
          <Card>
            <Pressable
              onPress={moveToTomorrow}
              accessibilityRole="button"
              style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14 }}
            >
              <Icon name="moon" size={18} color={p.accent} />
              <Text style={{ flex: 1, fontSize: 14, color: p.text }}>
                {t("unfinishedTonight", { n: unfinished.length })}
              </Text>
              <Text style={{ fontSize: 13, fontWeight: "600", color: p.accent }}>
                {t("moveToTomorrow")}
              </Text>
            </Pressable>
          </Card>
        )}

        <FocusPill tasks={allTasks} />

        <GettingStartedCard tasks={allTasks} signedIn={state === "signed_in"} />

        {allDone && (
          <Animated.View
            style={styles.restWrap}
            accessible
            entering={firstCelebration ? ZoomIn.springify().damping(12) : undefined}
          >
            <View style={[styles.restShadow, { backgroundColor: p.pink }]} pointerEvents="none" />
            <View style={[styles.restCard, { backgroundColor: p.surface, borderColor: p.accent }]}>
              <Text style={{ fontSize: 16, fontWeight: "700" }}>{t("restTitle")}</Text>
              <Text style={{ fontSize: 13.5, color: p.textMuted }}>
                {t("restText", { n: prog.done })}
              </Text>
            </View>
          </Animated.View>
        )}

        {groups.length === 0 && !(filter === "today" && prog.total > 0) && (
          <View style={{ alignItems: "center", gap: 10, marginTop: 48, paddingHorizontal: 24 }}>
            <Image
              source={LOGO}
              style={{ width: 72, height: 72, borderRadius: 18 }}
              accessible={false}
            />
            <Text style={{ textAlign: "center", color: p.textMuted, lineHeight: 21 }}>
              {filter === "today"
                ? `${t("dayClearTitle")}
${t("dayClearText")}`
                : filter === "upcoming"
                  ? t("emptyUpcoming")
                  : t("emptyNoDate")}
            </Text>
            {/* a few ideas to start from: tapping one opens quick add with it filled in */}
            <View
              style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" }}
            >
              {(lang === "vi"
                ? ["Họp nhóm 9h-10h", "Đọc sách 30 phút 20h", "Gọi điện cho mẹ ngày mai"]
                : ["Team meeting 9-10am", "Read 30 minutes 8pm", "Call mom tomorrow"]
              ).map((x) => (
                <Pressable
                  key={x}
                  onPress={() => router.push({ pathname: "/quick-add", params: { text: x } })}
                  accessibilityRole="button"
                  style={pressable({
                    paddingHorizontal: 14,
                    height: 34,
                    borderRadius: 17,
                    borderWidth: 1,
                    borderStyle: "dashed",
                    borderColor: p.textFaint,
                    justifyContent: "center",
                  })}
                >
                  <Text style={{ fontSize: 13, color: p.textMuted }}>{x}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        )}

        {groups.map((g) => (
          <View key={g.key} style={{ gap: 8, marginTop: 6 }}>
            {g.key === "overdue" && earlierHidden ? (
              <Pressable
                onPress={() => store.setSetting("earlierHidden", "")}
                accessibilityRole="button"
                style={[styles.groupHeader, { minHeight: 44 }]}
              >
                <SectionLabel>{t("earlierTitle", { n: g.tasks.length })}</SectionLabel>
                <Text style={{ fontSize: 13, fontWeight: "600", color: p.violetText }}>
                  {t("earlierShow")}
                </Text>
              </Pressable>
            ) : g.key === "overdue" ? (
              <View style={[styles.earlier, { backgroundColor: p.accentSoft }]}>
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ fontSize: 15, fontWeight: "700" }}>
                      {t("earlierTitle", { n: g.tasks.length })}
                    </Text>
                    <Text style={{ fontSize: 13, color: p.textSoft }}>{t("earlierText")}</Text>
                  </View>
                  <Pressable
                    onPress={() => store.setSetting("earlierHidden", today)}
                    accessibilityRole="button"
                    accessibilityLabel={t("earlierHide")}
                    hitSlop={12}
                  >
                    <Icon name="x" size={18} color={p.textSoft} />
                  </Pressable>
                </View>
                <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                  <Chip
                    label={t("moveToToday")}
                    selected
                    onPress={() => moveAll(g.tasks, today, "movedToToday")}
                  />
                  <Chip
                    label={t("pickDay")}
                    onPress={() => when.askDay(today, (d) => moveAllTo(g.tasks, d), today)}
                  />
                  <Chip label={t("letGo")} onPress={() => letGo(g.tasks)} />
                </View>
              </View>
            ) : (
              <View style={styles.groupHeader}>
                <SectionLabel>{groupLabel(g)}</SectionLabel>
              </View>
            )}
            <Card hidden={g.key === "overdue" && earlierHidden}>
              {(g.key === "done" && !showAllDone && g.tasks.length > DONE_SHOWN
                ? g.tasks.slice(0, DONE_SHOWN)
                : g.tasks
              ).map((task, i) => (
                <Appear key={task.id} index={i}>
                  {i > 0 && <Divider />}
                  <TaskRow
                    task={task}
                    today={today}
                    select={{
                      active: selecting,
                      picked: picked.has(task.id),
                      toggle: () => toggle(task.id),
                    }}
                  />
                </Appear>
              ))}
              {g.key === "done" && g.tasks.length > DONE_SHOWN && (
                <Pressable
                  onPress={() => setShowAllDone((v) => !v)}
                  accessibilityRole="button"
                  style={{ padding: 12, alignItems: "center" }}
                >
                  <Text style={{ fontSize: 14, fontWeight: "600", color: p.violetText }}>
                    {showAllDone ? t("doneShowLess") : t("doneShowAll", { n: g.tasks.length })}
                  </Text>
                </Pressable>
              )}
            </Card>
          </View>
        ))}
      </ScrollView>
      {when.element}
    </Screen>
  );
}

const DONE_SHOWN = 5;
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Metro bundles an image by require
const LOGO = require("../../assets/icon.png") as number;

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" },
  groupHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  ring: { width: RING, height: RING, alignItems: "center", justifyContent: "center" },
  ringText: { position: "absolute", fontSize: 16, fontWeight: "700" },
  ringDone: {
    position: "absolute",
    width: RING - 10,
    height: RING - 10,
    borderRadius: (RING - 10) / 2,
    borderWidth: 2,
    borderColor: "#121016",
    backgroundColor: "#FF5C93",
    alignItems: "center",
    justifyContent: "center",
  },
  earlier: { borderRadius: 18, padding: 14, gap: 10 },
  restWrap: { marginBottom: 14, marginRight: 4 },
  restCard: { borderWidth: 2, borderRadius: 18, padding: 16, gap: 4 },
  restShadow: { position: "absolute", left: 4, top: 4, right: -4, bottom: -4, borderRadius: 18 },
  nextCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    padding: 14,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
  },
  nextIcon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
});
