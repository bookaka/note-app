/**
 * Plan my day: pick what today is for from what is left over and what has no day, put it in order,
 * and start the day. The rules are in tasks/plan.ts (the web plans the same way).
 */
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore, useT } from "../src/store/provider";
import { rangeLabel } from "../src/tasks/dates";
import { relativeDay } from "../src/tasks/format";
import type { Task } from "../src/tasks/model";
import { moveItem, planChoices, startDay, startingOrder } from "../src/tasks/plan";
import { useTasks } from "../src/tasks/use-tasks";
import { Check, Divider, GlassButton, Screen, SectionLabel, Title } from "../src/ui/kit";
import { Text } from "../src/ui/text";
import { usePalette } from "../src/ui/theme";
import { useToast } from "../src/ui/toast";

export default function PlanScreen() {
  const p = usePalette();
  const { t, lang } = useT();
  const store = useStore();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const { tasks, today } = useTasks();
  const choices = useMemo(() => planChoices(tasks, today), [tasks, today]);
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(choices.today.map((x) => x.id)),
  );
  const [step, setStep] = useState<1 | 2>(1);
  const [order, setOrder] = useState<Task[]>([]);
  const all = [...choices.earlier, ...choices.today, ...choices.someday];
  const toggle = (id: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const next = () => {
    setOrder(startingOrder(all.filter((x) => picked.has(x.id))));
    setStep(2);
  };
  const start = () => {
    const before = startDay(store, order, today);
    store.setSetting("lastPlanned", today);
    toast({
      message: t("planStarted", { n: order.length }),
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
              {i > 0 && <Divider />}
              <Pressable
                onPress={() => toggle(x.id)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: picked.has(x.id) }}
                accessibilityLabel={x.title}
                style={styles.row}
              >
                <Check done={picked.has(x.id)} label={x.title} onPress={() => toggle(x.id)} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: "600" }}>{x.title}</Text>
                  <Text style={{ fontSize: 12, color: p.textMuted }}>
                    {[
                      x.day !== null && x.day < today ? relativeDay(lang, x.day, today) : "",
                      rangeLabel(x, lang),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                </View>
              </Pressable>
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
          paddingTop: insets.top + 14,
          paddingBottom: insets.bottom + 110,
          gap: 14,
        }}
      >
        <View style={{ gap: 4 }}>
          <Title>{t("planTitle")}</Title>
          <Text style={{ fontSize: 14, color: p.textMuted }}>
            {step === 1 ? t("planPick") : t("planOrderHint")}
          </Text>
        </View>
        {step === 1 ? (
          <>
            {all.length === 0 && (
              <Text style={{ color: p.textMuted, textAlign: "center", marginTop: 30 }}>
                {t("planNothing")}
              </Text>
            )}
            {section(t("planEarlier"), choices.earlier)}
            {section(t("planOnToday"), choices.today)}
            {section(t("planSomeday"), choices.someday)}
          </>
        ) : (
          <View style={[styles.card, { backgroundColor: p.surface, borderColor: p.hairline }]}>
            {order.map((x, i) => (
              <View key={x.id}>
                {i > 0 && <Divider />}
                <View style={styles.row}>
                  <View style={[styles.n, { backgroundColor: p.accentSoft }]}>
                    <Text style={{ fontWeight: "800", fontSize: 13 }}>{i + 1}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 15, fontWeight: "600" }}>{x.title}</Text>
                    <Text style={{ fontSize: 12, color: p.textMuted }}>{rangeLabel(x, lang)}</Text>
                  </View>
                  <GlassButton
                    icon="arrow-up"
                    label={`${t("moveUp")}: ${x.title}`}
                    onPress={() => setOrder(moveItem(order, i, -1))}
                  />
                  <GlassButton
                    icon="arrow-down"
                    label={`${t("moveDown")}: ${x.title}`}
                    onPress={() => setOrder(moveItem(order, i, 1))}
                  />
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
      <View style={[styles.bar, { paddingBottom: insets.bottom + 12, backgroundColor: p.bg }]}>
        {step === 1 ? (
          <>
            <Pressable
              onPress={() => router.back()}
              accessibilityRole="button"
              style={styles.ghost}
            >
              <Text style={{ fontWeight: "700" }}>{t("cancel")}</Text>
            </Pressable>
            <Pressable
              onPress={next}
              disabled={picked.size === 0}
              accessibilityRole="button"
              style={[
                styles.primary,
                { backgroundColor: p.accent, opacity: picked.size ? 1 : 0.4 },
              ]}
            >
              <Text style={{ color: p.onAccent, fontWeight: "800" }}>
                {t("planNext", { n: picked.size })}
              </Text>
            </Pressable>
          </>
        ) : (
          <>
            <Pressable onPress={() => setStep(1)} accessibilityRole="button" style={styles.ghost}>
              <Text style={{ fontWeight: "700" }}>{t("planBack")}</Text>
            </Pressable>
            <Pressable
              onPress={start}
              accessibilityRole="button"
              style={[styles.primary, { backgroundColor: p.accent }]}
            >
              <Text style={{ color: p.onAccent, fontWeight: "800" }}>{t("planStart")}</Text>
            </Pressable>
          </>
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14 },
  n: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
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
  ghost: { height: 46, paddingHorizontal: 18, borderRadius: 23, justifyContent: "center" },
  primary: { height: 46, paddingHorizontal: 22, borderRadius: 23, justifyContent: "center" },
});
