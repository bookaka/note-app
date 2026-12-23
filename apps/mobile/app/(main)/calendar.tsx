/**
 * Calendar (P14): a week at a glance and the chosen day's tasks. A dot under a day says it has
 * tasks; repeating tasks show on the days they reach.
 */
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useT } from "../../src/store/provider";
import { addDays, addMonths, isDoneOn, isOnDay, monthGrid, weekStart } from "../../src/tasks/dates";
import { longDate, monthName, weekdayShort } from "../../src/tasks/format";
import { todayGroups } from "../../src/tasks/groups";
import type { Task } from "../../src/tasks/model";
import { useTasks } from "../../src/tasks/use-tasks";
import { Icon } from "../../src/ui/icon";
import { Appear, pressable } from "../../src/ui/motion";
import { ZoomIn } from "react-native-reanimated";
import Animated from "react-native-reanimated";
import {
  Card,
  Divider,
  GlassButton,
  Screen,
  Segmented,
  SectionLabel,
  Title,
} from "../../src/ui/kit";
import { BAR_SPACE } from "../../src/ui/tab-bar";
import { TaskRow } from "../../src/ui/task-row";
import { DaySchedule } from "../../src/ui/day-schedule";
import { Text } from "../../src/ui/text";
import { usePullRefresh } from "../../src/ui/pull-refresh";
import { usePalette } from "../../src/ui/theme";

/** The tasks that belong on a day, in time order (and, today, the overdue ones first). */
function tasksOn(tasks: Task[], day: string, today: string): Task[] {
  if (day === today) {
    return todayGroups(tasks, today).flatMap((g) => g.tasks);
  }
  return tasks
    .filter((t) => isOnDay(t, day))
    .sort((a, b) => (a.startMin ?? 24 * 60) - (b.startMin ?? 24 * 60) || a.createdAt - b.createdAt);
}

export default function CalendarScreen() {
  const { t, lang } = useT();
  const p = usePalette();
  const refresh = usePullRefresh();
  const insets = useSafeAreaInsets();
  const { tasks, today } = useTasks();
  const [selected, setSelected] = useState(today);
  const [mode, setMode] = useState<"week" | "month">("week");
  const [blocks, setBlocks] = useState(false);
  const [carrying, setCarrying] = useState(false);
  const start = weekStart(selected);
  const weeks = useMemo(
    () =>
      mode === "week"
        ? [Array.from({ length: 7 }, (_, i) => addDays(start, i))]
        : monthGrid(selected),
    [mode, start, selected],
  );
  const step = mode === "week" ? 7 : 0;
  const move = (dir: 1 | -1) =>
    setSelected(mode === "week" ? addDays(selected, dir * step) : addMonths(selected, dir));
  const dayTasks = tasksOn(tasks, selected, today);

  return (
    <Screen>
      <ScrollView
        refreshControl={refresh}
        scrollEnabled={!carrying}
        contentContainerStyle={{
          paddingTop: insets.top + 14,
          paddingBottom: BAR_SPACE + 20,
          paddingHorizontal: 20,
          gap: 14,
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <View>
            <Text style={{ fontSize: 13, color: p.textMuted, fontWeight: "500" }}>
              {selected.slice(0, 4)}
            </Text>
            <Title>{monthName(lang, selected)}</Title>
          </View>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <GlassButton
              icon="chevron-left"
              label={mode === "week" ? t("previousWeek") : t("previousMonth")}
              onPress={() => move(-1)}
            />
            <GlassButton
              icon="chevron-right"
              label={mode === "week" ? t("nextWeek") : t("nextMonth")}
              onPress={() => move(1)}
            />
          </View>
        </View>

        <Segmented
          label={t("calendarView")}
          value={mode}
          onChange={setMode}
          options={[
            { value: "week", label: t("viewWeek") },
            { value: "month", label: t("viewMonth") },
          ]}
        />

        <Card style={{ paddingVertical: 10, paddingHorizontal: 6 }}>
          {weeks.map((week) => (
            <View key={week[0]} style={{ flexDirection: "row" }}>
              {week.map((d) => {
                const on = d === selected;
                const isToday = d === today;
                const has = tasks.some((x) => isOnDay(x, d) && !isDoneOn(x, d));
                return (
                  <Pressable
                    key={d}
                    onPress={() => setSelected(d)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={longDate(lang, d)}
                    style={styles.day}
                  >
                    {week === weeks[0] && (
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: "600",
                          color: on ? p.accent : p.textMuted,
                        }}
                      >
                        {weekdayShort(lang, d)}
                      </Text>
                    )}
                    <View
                      style={[
                        styles.num,
                        {
                          backgroundColor: on ? p.accent : "transparent",
                          borderColor: isToday && !on ? p.accent : "transparent",
                        },
                      ]}
                    >
                      <Text
                        style={{
                          fontSize: 16,
                          fontWeight: "600",
                          color: on
                            ? p.onAccent
                            : isToday
                              ? p.accent
                              : mode === "month" && d.slice(0, 7) !== selected.slice(0, 7)
                                ? p.textFaint
                                : p.text,
                        }}
                      >
                        {Number(d.slice(8))}
                      </Text>
                    </View>
                    <View
                      style={[styles.dot, { backgroundColor: has ? p.accent : "transparent" }]}
                    />
                  </Pressable>
                );
              })}
            </View>
          ))}
        </Card>

        <View style={styles.dayHeader}>
          <SectionLabel>{longDate(lang, selected)}</SectionLabel>
          {selected !== today && (
            <Pressable onPress={() => setSelected(today)} accessibilityRole="button" hitSlop={8}>
              <Text style={{ fontSize: 13, fontWeight: "600", color: p.accent }}>
                {t("goToToday")}
              </Text>
            </Pressable>
          )}
        </View>

        {dayTasks.length > 0 && (
          <Pressable
            onPress={() => setBlocks((v) => !v)}
            accessibilityRole="switch"
            accessibilityState={{ checked: blocks }}
            style={[
              styles.add,
              { backgroundColor: blocks ? p.accentSoft : p.fill, alignSelf: "center" },
            ]}
          >
            <Icon name="clock" size={16} color={blocks ? p.accent : p.textMuted} />
            <Text style={{ fontWeight: "600", color: blocks ? p.accent : p.textMuted }}>
              {t("scheduleToggle")}
            </Text>
          </Pressable>
        )}
        {blocks && dayTasks.length > 0 ? (
          <DaySchedule
            tasks={dayTasks}
            day={selected}
            isToday={selected === today}
            onDragging={setCarrying}
          />
        ) : dayTasks.length === 0 ? (
          <View style={{ alignItems: "center", gap: 12, marginTop: 24 }}>
            <Text style={{ color: p.textMuted }}>{t("nothingThisDay")}</Text>
            <Pressable
              onPress={() => router.push({ pathname: "/quick-add", params: { day: selected } })}
              accessibilityRole="button"
              style={[styles.add, { backgroundColor: p.accentSoft }]}
            >
              <Icon name="plus" size={16} color={p.accent} />
              <Text style={{ fontWeight: "600", color: p.accent }}>{t("addTask")}</Text>
            </Pressable>
          </View>
        ) : (
          <Card>
            {dayTasks.map((task, i) => (
              <Appear key={task.id} index={i}>
                {i > 0 && <Divider />}
                <TaskRow task={task} today={selected} now={today} />
              </Appear>
            ))}
          </Card>
        )}
        {dayTasks.length > 0 && (
          <Pressable
            onPress={() => router.push({ pathname: "/quick-add", params: { day: selected } })}
            accessibilityRole="button"
            style={[styles.add, { backgroundColor: p.accentSoft, alignSelf: "center" }]}
          >
            <Icon name="plus" size={16} color={p.accent} />
            <Text style={{ fontWeight: "600", color: p.accent }}>{t("addTask")}</Text>
          </Pressable>
        )}
      </ScrollView>
      <Animated.View
        entering={ZoomIn.springify().damping(14).delay(120)}
        style={[styles.fabWrap, { bottom: Math.max(insets.bottom, 10) + 8 + 78 }]}
      >
        <Pressable
          onPress={() => router.push({ pathname: "/quick-add", params: { day: selected } })}
          accessibilityRole="button"
          accessibilityLabel={t("addTask")}
          style={pressable([styles.fab, { backgroundColor: p.accent, shadowColor: p.shadow }])}
        >
          <Icon name="plus" size={24} color={p.onAccent} />
        </Pressable>
      </Animated.View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between" },
  day: { flex: 1, alignItems: "center", gap: 4, paddingVertical: 4 },
  num: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
  },
  fabWrap: { position: "absolute", right: 22 },
  fab: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    shadowOpacity: 0.5,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
  dot: { width: 5, height: 5, borderRadius: 3 },
  dayHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  add: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 40,
    paddingHorizontal: 16,
    borderRadius: 20,
  },
});
