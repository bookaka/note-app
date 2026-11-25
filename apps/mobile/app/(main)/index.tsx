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
import { addDays, timeLabel } from "../../src/tasks/dates";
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
import { completeTask } from "../../src/tasks/link";
import { useTasks } from "../../src/tasks/use-tasks";
import { useStore, useT } from "../../src/store/provider";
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
import { usePalette } from "../../src/ui/theme";
import { useToast } from "../../src/ui/toast";

export default function ChecklistScreen() {
  const p = usePalette();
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
    for (const x of pickedTasks()) completeTask(store, x, true, today);
    setPicked(new Set());
  };
  const tomorrowAll = () => {
    const before = pickedTasks().map((x) => ({ id: x.id, day: x.day }));
    for (const b of before) store.updateTask(b.id, { day: addDays(today, 1) });
    setPicked(new Set());
    toast({
      message: t("movedToTomorrow", { n: before.length }),
      actionLabel: t("undo"),
      onAction: () => {
        for (const b of before) store.updateTask(b.id, { day: b.day });
      },
    });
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
  const moveToTomorrow = () => {
    const before = unfinished.map((x) => ({ id: x.id, day: x.day }));
    const tomorrow = addDays(today, 1);
    for (const x of unfinished) store.updateTask(x.id, { day: tomorrow });
    toast({
      message: t("movedToTomorrow", { n: before.length }),
      actionLabel: t("undo"),
      onAction: () => {
        for (const b of before) store.updateTask(b.id, { day: b.day });
      },
    });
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
        )}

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

        {groups.length === 0 && (
          <View style={{ alignItems: "center", gap: 10, marginTop: 48, paddingHorizontal: 24 }}>
            <View
              style={{
                width: 64,
                height: 64,
                borderRadius: 32,
                backgroundColor: p.accentSoft,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon
                name={filter === "today" ? "sun" : filter === "upcoming" ? "calendar" : "inbox"}
                size={28}
                color={p.accent}
              />
            </View>
            <Text style={{ textAlign: "center", color: p.textMuted, lineHeight: 21 }}>
              {filter === "today"
                ? t("emptyToday")
                : filter === "upcoming"
                  ? t("emptyUpcoming")
                  : t("emptyNoDate")}
            </Text>
          </View>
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
                  <TaskRow
                    task={task}
                    today={today}
                    select={{
                      active: selecting,
                      picked: picked.has(task.id),
                      toggle: () => toggle(task.id),
                    }}
                  />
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
