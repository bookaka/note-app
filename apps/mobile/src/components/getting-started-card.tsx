/**
 * "Getting started": a short card at the top of a new person's Checklist. Each step is ticked by
 * what they have really done; tapping a step goes where it is done. It leaves by itself when every
 * step is done, or when the person hides it.
 */
import { router } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { gettingStarted, DISMISSED, type StepId } from "../getting-started";
import { useNewNote } from "../new-note";
import { useStore, useStoreQuery, useT } from "../store/provider";
import type { Task } from "../tasks/model";
import { Icon } from "../ui/icon";
import { Text } from "../ui/text";
import { usePalette } from "../ui/theme";

export function GettingStartedCard({ tasks, signedIn }: { tasks: Task[]; signedIn: boolean }) {
  const p = usePalette();
  const { t } = useT();
  const store = useStore();
  const newNote = useNewNote();
  const dismissed = useStoreQuery((s) => s.getSetting("gettingStarted"));
  const noteCount = useStoreQuery((s) => s.recentNotes(1).length);
  const progress = gettingStarted({ tasks, noteCount, signedIn, dismissed });
  if (!progress.show) return null;
  const go = (id: StepId) => {
    if (id === "task") router.push("/quick-add");
    else if (id === "note") newNote();
    else if (id === "sync") router.push("/sign-in");
  };
  return (
    <View
      style={[styles.card, { backgroundColor: p.surface, borderColor: p.hairline }]}
      accessibilityRole="summary"
    >
      <View style={styles.head}>
        <Text style={styles.title}>{t("gettingStarted")}</Text>
        <Text style={{ color: p.textMuted, fontSize: 12.5 }}>
          {progress.doneCount}/{progress.steps.length}
        </Text>
        <View style={{ flex: 1 }} />
        <Pressable
          onPress={() => store.setSetting("gettingStarted", DISMISSED)}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t("gettingStartedDismiss")}
        >
          <Icon name="x" size={18} color={p.textMuted} />
        </Pressable>
      </View>
      {progress.steps.map((s) => (
        <Pressable
          key={s.id}
          disabled={s.done || s.id === "tick"}
          onPress={() => go(s.id)}
          accessibilityRole="button"
          accessibilityState={{ checked: s.done }}
          accessibilityLabel={`${t(s.titleKey)}. ${t(s.hintKey)}`}
          style={styles.step}
        >
          <View
            style={[
              styles.dot,
              s.done
                ? { backgroundColor: p.accent, borderColor: p.accent }
                : { borderColor: p.textFaint },
            ]}
          >
            {s.done && <Icon name="check" size={13} color={p.onAccent} />}
          </View>
          <View style={{ flex: 1 }}>
            <Text
              style={[
                styles.stepTitle,
                s.done && { textDecorationLine: "line-through", color: p.textMuted },
              ]}
            >
              {t(s.titleKey)}
            </Text>
            {!s.done && <Text style={{ fontSize: 12.5, color: p.textMuted }}>{t(s.hintKey)}</Text>}
          </View>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 8 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { fontSize: 15, fontWeight: "700" },
  step: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 4 },
  dot: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  stepTitle: { fontSize: 14.5, fontWeight: "600" },
});
