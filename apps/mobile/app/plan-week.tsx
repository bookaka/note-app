/** Plan next week: give what is open a day from Monday to Sunday (the rules are in tasks/plan.ts). */
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore, useT } from "../src/store/provider";
import { rangeLabel } from "../src/tasks/dates";
import { relativeDay, weekdayName, weekdayShort } from "../src/tasks/format";
import type { Task } from "../src/tasks/model";
import { nextWeek, planWeek, weekChoices } from "../src/tasks/plan";
import { useTasks } from "../src/tasks/use-tasks";
import { Button, Chip, Divider, Screen, SectionLabel } from "../src/ui/kit";
import { Text } from "../src/ui/text";
import { usePalette } from "../src/ui/theme";
import { useToast } from "../src/ui/toast";

export default function PlanWeekScreen() {
  const p = usePalette();
  const { t, lang } = useT();
  const store = useStore();
  const toast = useToast();
  const insets = useSafeAreaInsets();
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
    toast({
      message: t("planWeekSaved", { n: before.length }),
      actionLabel: t("undo"),
      onAction: () => {
        for (const b of before) store.updateTask(b.id, { day: b.day });
      },
    });
    router.back();
  };
  const section = (title: string, list: Task[]) =>
    list.length > 0 && (
      <View style={{ gap: 6 }}>
        <SectionLabel>{`${title} · ${list.length}`}</SectionLabel>
        <View style={[styles.card, { backgroundColor: p.surface, borderColor: p.hairline }]}>
          {list.map((x, i) => (
            <View key={x.id}>
              {i > 0 && <Divider inset={14} />}
              <View style={{ padding: 14, gap: 10 }}>
                <View>
                  <Text style={{ fontSize: 15, fontWeight: "600" }}>{x.title}</Text>
                  {(x.day !== null || x.startMin !== null) && (
                    <Text style={{ fontSize: 12, color: p.textMuted }}>
                      {[x.day !== null ? relativeDay(lang, x.day, today) : "", rangeLabel(x, lang)]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  )}
                </View>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {week.map((d) => (
                    <Chip
                      key={d}
                      label={weekdayShort(lang, d)}
                      accessibilityLabel={`${x.title}: ${weekdayName(lang, d)}`}
                      selected={(days.get(x.id) ?? x.day) === d}
                      onPress={() => choose(x.id, d)}
                    />
                  ))}
                </View>
              </View>
            </View>
          ))}
        </View>
      </View>
    );
  return (
    <Screen>
      <ScrollView
        contentContainerStyle={{
          padding: 20,
          paddingTop: 8,
          paddingBottom: insets.bottom + 110,
          gap: 14,
        }}
      >
        <Text style={{ fontSize: 14, color: p.textMuted }}>{t("planWeekHint")}</Text>
        {all.length === 0 && (
          <Text style={{ color: p.textMuted, textAlign: "center", marginTop: 30 }}>
            {t("planNothing")}
          </Text>
        )}
        {section(t("planWeekOpen"), choices.earlier)}
        {section(t("planWeekOn"), choices.today)}
        {section(t("planSomeday"), choices.someday)}
      </ScrollView>
      <View style={[styles.bar, { paddingBottom: insets.bottom + 12, backgroundColor: p.bg }]}>
        <Button variant="secondary" label={t("cancel")} onPress={() => router.back()} />
        <Button label={t("planWeekSave", { n: changed })} disabled={changed === 0} onPress={save} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  bar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 10,
    paddingHorizontal: 20,
    paddingTop: 10,
  },
});
