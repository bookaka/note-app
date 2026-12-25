/** Review: how the day went, what is still open, one line for the Daily log, and the week. */
import { useMemo, useState } from "react";
import { router } from "expo-router";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore, useT } from "../src/store/provider";
import { addDays } from "../src/tasks/dates";
import { relativeDay, weekdayName, weekdayShort } from "../src/tasks/format";
import { addToDailyLog, dayReview, weekReview } from "../src/tasks/review";
import { useTasks } from "../src/tasks/use-tasks";
import { Button, Chip, Divider, Screen, SectionLabel } from "../src/ui/kit";
import { usePickWhen } from "../src/ui/pick-when";
import { Text, TextInput } from "../src/ui/text";
import { usePalette } from "../src/ui/theme";
import { useToast } from "../src/ui/toast";

export default function ReviewScreen() {
  const p = usePalette();
  const { t, lang } = useT();
  const store = useStore();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const { tasks, today } = useTasks();
  const day = useMemo(() => dayReview(tasks, today), [tasks, today]);
  const week = useMemo(() => weekReview(tasks, today), [tasks, today]);
  const [line, setLine] = useState("");
  const when = usePickWhen();
  const total = day.done.length + day.open.length;
  const peak = Math.max(1, ...week.days.map((d) => d.done));
  const card = { backgroundColor: p.surface, borderColor: p.hairline };
  return (
    <Screen>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          padding: 20,
          paddingTop: 8,
          paddingBottom: insets.bottom + 40,
          gap: 14,
        }}
      >
        <View style={{ gap: 4 }}>
          <Text style={{ fontSize: 14, color: p.textMuted }}>
            {t("reviewDoneOf", { done: day.done.length, total })}
          </Text>
        </View>

        {day.done.length > 0 && (
          <View style={{ gap: 6 }}>
            <SectionLabel>{t("actionDone")}</SectionLabel>
            <View style={[styles.card, card]}>
              {day.done.map((x, i) => (
                <View key={x.id}>
                  {i > 0 && <Divider />}
                  <Text
                    style={{
                      padding: 14,
                      color: p.textMuted,
                      textDecorationLine: "line-through",
                    }}
                  >
                    {x.title}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        )}

        <View style={{ gap: 6 }}>
          <SectionLabel>{t("reviewOpen")}</SectionLabel>
          {day.open.length === 0 ? (
            <Text style={{ color: p.textMuted }}>{t("reviewNothingOpen")}</Text>
          ) : (
            <View style={[styles.card, card]}>
              {day.open.map((x, i) => (
                <View key={x.id}>
                  {i > 0 && <Divider />}
                  <View style={{ padding: 14, gap: 10 }}>
                    <Text style={{ fontSize: 15, fontWeight: "600" }}>{x.title}</Text>
                    {/* moving or letting go of a repeating task would change all its days */}
                    {x.repeat === "none" && (
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                        <Button
                          compact
                          label={t("moveToTomorrow")}
                          onPress={() => {
                            const before = x.day;
                            store.updateTask(x.id, { day: addDays(today, 1) });
                            toast({
                              message: t("movedToTomorrow", { n: 1 }),
                              actionLabel: t("undo"),
                              onAction: () => store.updateTask(x.id, { day: before }),
                            });
                          }}
                        />
                        <Button
                          compact
                          variant="secondary"
                          label={t("pickDay")}
                          onPress={() =>
                            when.askDay(
                              addDays(today, 1),
                              (to) => {
                                const before = x.day;
                                store.updateTask(x.id, { day: to });
                                toast({
                                  message: t("movedToDay", {
                                    n: 1,
                                    day: relativeDay(lang, to, today),
                                  }),
                                  actionLabel: t("undo"),
                                  onAction: () => store.updateTask(x.id, { day: before }),
                                });
                              },
                              today,
                            )
                          }
                        />
                        <Button
                          compact
                          variant="secondary"
                          label={t("letGo")}
                          onPress={() => {
                            const steps = store.subtasksOf(x.id);
                            store.deleteTask(x.id);
                            toast({
                              message: t("letGone", { n: 1 }),
                              actionLabel: t("undo"),
                              onAction: () => {
                                store.restoreTask(x);
                                for (const s of steps) store.restoreTask(s);
                              },
                            });
                          }}
                        />
                      </View>
                    )}
                  </View>
                </View>
              ))}
            </View>
          )}
        </View>

        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 13, fontWeight: "600", color: p.textMuted }}>
            {t("reviewLine")}
          </Text>
          <TextInput
            value={line}
            onChangeText={setLine}
            accessibilityLabel={t("reviewLine")}
            style={[styles.input, { color: p.text, backgroundColor: p.fill }]}
          />
          <Button
            label={t("reviewSave")}
            disabled={line.trim() === ""}
            onPress={() => {
              addToDailyLog(store, today, line);
              setLine("");
              toast({ message: t("reviewSaved") });
            }}
          />
        </View>

        <View style={{ gap: 6 }}>
          <SectionLabel>{t("reviewWeek")}</SectionLabel>
          {week.total === 0 ? (
            <Text style={{ color: p.textMuted }}>{t("reviewQuiet")}</Text>
          ) : (
            <View style={[styles.card, card, { padding: 16, gap: 12 }]}>
              <View
                style={styles.bars}
                accessible
                accessibilityLabel={t(week.total === 1 ? "reviewWeekTotalOne" : "reviewWeekTotal", {
                  n: week.total,
                })}
              >
                {week.days.map((d) => (
                  <View key={d.day} style={styles.col}>
                    <Text style={{ fontSize: 12, color: p.textMuted }}>{d.done || ""}</Text>
                    <View
                      style={{
                        width: "100%",
                        maxWidth: 34,
                        height: Math.max(4, (d.done / peak) * 90),
                        borderRadius: 8,
                        borderWidth: 2,
                        borderColor: "#121016",
                        backgroundColor: d.day === week.best ? p.pink : p.fill,
                      }}
                    />
                    <Text style={{ fontSize: 12, color: p.textMuted }}>
                      {weekdayShort(lang, d.day)}
                    </Text>
                  </View>
                ))}
              </View>
              <Text style={{ color: p.textMuted }}>
                {t(week.total === 1 ? "reviewWeekTotalOne" : "reviewWeekTotal", { n: week.total })}
                {week.best ? ` · ${t("reviewBest", { day: weekdayName(lang, week.best) })}` : ""}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {week.byList.map((l) => (
                  <Chip
                    key={l.list}
                    label={`${l.list ? `#${l.list}` : t("reviewNoList")} · ${l.done}`}
                  />
                ))}
              </View>
            </View>
          )}
          <Button
            variant="secondary"
            icon="calendar"
            label={t("planWeek")}
            onPress={() => router.push("/plan-week")}
          />
        </View>
      </ScrollView>
      {when.element}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  input: { height: 48, borderRadius: 16, paddingHorizontal: 16, fontSize: 15 },
  bars: { flexDirection: "row", alignItems: "flex-end", gap: 8, height: 130 },
  col: { flex: 1, alignItems: "center", justifyContent: "flex-end", gap: 4 },
});
