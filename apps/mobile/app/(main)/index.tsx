/**
 * Checklist (P14): the day's tasks and the ones coming up, from every note and from quick add.
 * Today's list is grouped as overdue, anytime, morning, afternoon, evening and done; a thin bar
 * shows how much of today is finished.
 */
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "../../src/ui/text";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "../../src/sync/provider";
import { timeLabel } from "../../src/tasks/dates";
import { longDate, relativeDay } from "../../src/tasks/format";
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
import { useTasks } from "../../src/tasks/use-tasks";
import { useStore, useT } from "../../src/store/provider";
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
import { usePalette } from "../../src/ui/theme";

export default function ChecklistScreen() {
  const p = usePalette();
  const { t, lang } = useT();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const { tasks, today, nowMin } = useTasks();
  const { state, email } = useSession();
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
  const next = nextToday(tasks, today, nowMin);
  const fraction = prog.total === 0 ? 0 : prog.done / prog.total;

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

  const avatar = state !== "signed_out" && email ? email.charAt(0).toUpperCase() : "·";

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 14,
          paddingBottom: BAR_SPACE + 20,
          paddingHorizontal: 20,
          gap: 12,
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <View style={{ gap: 2 }}>
            <Text style={{ fontSize: 13, fontWeight: "500", color: p.textMuted }}>
              {longDate(lang, today)}
            </Text>
            <Title>{t("checklistTitle")}</Title>
          </View>
          <GlassButton
            label={t("account")}
            text={avatar}
            onPress={() => router.push("/settings")}
          />
        </View>

        {filter === "today" && (
          <View style={{ gap: 8 }}>
            <View style={styles.progressText}>
              <Text style={{ fontSize: 13, color: p.textMuted }}>
                {t("progressToday", { done: prog.done, total: prog.total })}
              </Text>
              {next?.startMin != null && (
                <Text style={{ fontSize: 13, color: p.textMuted }}>
                  {t("nextAt", { time: timeLabel(next.startMin, lang) })}
                </Text>
              )}
            </View>
            <View
              accessibilityRole="progressbar"
              accessibilityValue={{ min: 0, max: prog.total, now: prog.done }}
              style={{ height: 4, borderRadius: 2, backgroundColor: p.fill }}
            >
              <View
                style={{
                  height: 4,
                  borderRadius: 2,
                  width: `${fraction * 100}%`,
                  backgroundColor: p.accent,
                }}
              />
            </View>
          </View>
        )}

        <View style={{ marginTop: 4 }}>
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
        </View>

        {groups.length === 0 && (
          <Text
            style={{
              textAlign: "center",
              color: p.textMuted,
              marginTop: 36,
              paddingHorizontal: 24,
              lineHeight: 21,
            }}
          >
            {filter === "today"
              ? t("emptyToday")
              : filter === "upcoming"
                ? t("emptyUpcoming")
                : t("emptyNoDate")}
          </Text>
        )}

        {groups.map((g) => (
          <View key={g.key} style={{ gap: 8, marginTop: 6 }}>
            <View style={styles.groupHeader}>
              <SectionLabel tone={g.key === "overdue" ? "danger" : undefined}>
                {groupLabel(g)}
              </SectionLabel>
              {g.key === "overdue" && (
                <Pressable
                  onPress={() => {
                    for (const task of g.tasks) store.updateTask(task.id, { day: today });
                  }}
                  accessibilityRole="button"
                  hitSlop={8}
                >
                  <Text style={{ fontSize: 13, fontWeight: "600", color: p.accent }}>
                    {t("moveToToday")}
                  </Text>
                </Pressable>
              )}
            </View>
            <Card>
              {g.tasks.map((task, i) => (
                <View key={task.id}>
                  {i > 0 && <Divider />}
                  <TaskRow task={task} today={today} />
                </View>
              ))}
            </Card>
          </View>
        ))}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" },
  groupHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  progressText: { flexDirection: "row", justifyContent: "space-between" },
});
