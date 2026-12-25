/**
 * Focus on one task: a dark screen with a countdown, the task's steps to tick, and Done (which
 * finishes the task). The session is kept in the store and told when it ends: it goes on when the
 * screen is left or the app is in the background, and a notification says when the time is up.
 */
import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle } from "react-native-svg";
import { useStore, useStoreQuery, useT } from "../src/store/provider";
import { ensureNotificationPermission, setFocusAlarm } from "../src/expo-reminders";
import {
  clock,
  DEFAULT_SESSION,
  focusReminder,
  type FocusSession,
  readSession,
  secondsLeft,
  SESSION_CHOICES,
} from "../src/tasks/focus-timer";
import { completeTask } from "../src/tasks/link";
import { useClock } from "../src/tasks/use-tasks";
import { Chip } from "../src/ui/kit";
import { Subtasks } from "../src/ui/subtasks";
import { Text } from "../src/ui/text";
import { darkPalette, PaletteOverride } from "../src/ui/theme";

const SIZE = 240;
const R = 104;

export default function FocusScreen() {
  const { id, minutes: startMinutes } = useLocalSearchParams<{ id: string; minutes?: string }>();
  const { t } = useT();
  const store = useStore();
  const insets = useSafeAreaInsets();
  const { today } = useClock();
  const task = useStoreQuery((s) => (id ? s.getTask(id) : null));
  const [minutes, setMinutes] = useState<number>(
    startMinutes === "50" ? 50 : startMinutes === "15" ? 15 : DEFAULT_SESSION,
  );
  const [now, setNow] = useState(Date.now());
  const raw = useStoreQuery((s) => s.getSetting("focusSession"));
  const kept = readSession(raw, now);
  // a session of another task is left alone until Start is pressed here
  const session = kept !== null && kept.taskId === id ? kept : null;
  const endsAt = session?.endsAt ?? null;
  const paused = session !== null && session.endsAt === null ? session.left : null;
  const length = session?.minutes ?? minutes;
  const total = length * 60;
  const left = endsAt !== null ? secondsLeft(endsAt, now) : (paused ?? total);
  const running = endsAt !== null && left > 0;
  const finished = endsAt !== null && left === 0;
  const p = darkPalette;

  useEffect(() => {
    if (endsAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [endsAt]);
  useEffect(() => {
    if (finished) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  }, [finished]);

  /** Keeps the session (null = none) and sets the notification of its end right away. */
  const keep = (next: FocusSession | null) => {
    const at = Date.now();
    setNow(at);
    store.setSetting("focusSession", next ? JSON.stringify(next) : "");
    const [entry] = focusReminder(next, t("focusFinished"), task?.title ?? "", at);
    void setFocusAlarm(entry ?? null).catch((e: unknown) =>
      console.warn(`focus: ${e instanceof Error ? e.name : ""}`),
    );
  };
  const start = () => {
    if (!id) return;
    keep({ taskId: id, minutes: length, endsAt: Date.now() + left * 1000, left });
    // asked once; without it the timer still runs, only the notification is missing
    void ensureNotificationPermission(t("remindersChannel")).catch(() => false);
  };
  const pause = () => id && keep({ taskId: id, minutes: length, endsAt: null, left });
  const reset = () => keep(null);
  const c = 2 * Math.PI * R;
  const fraction = total === 0 ? 0 : left / total;

  return (
    <PaletteOverride palette={darkPalette}>
      <View
        style={[
          styles.screen,
          { backgroundColor: p.bg, paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 },
        ]}
      >
        <Text style={{ color: p.textMuted, fontWeight: "700", letterSpacing: 1 }}>
          {t("focusLabel", { n: length }).toUpperCase()}
        </Text>
        <Text style={{ color: p.text, fontSize: 24, fontWeight: "800", textAlign: "center" }}>
          {task?.title ?? ""}
        </Text>
        <Text style={{ color: p.textMuted, fontSize: 13, textAlign: "center" }}>
          {running ? t("focusKeepsGoing") : t("focusQuiet")}
        </Text>

        <View
          style={styles.ring}
          accessibilityRole="timer"
          accessibilityLabel={clock(left)}
          accessible
        >
          <Svg width={SIZE} height={SIZE}>
            <Circle
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={R}
              stroke={p.fill}
              strokeWidth={14}
              fill="none"
            />
            <Circle
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={R}
              stroke={p.pink}
              strokeWidth={14}
              strokeLinecap="round"
              fill="none"
              strokeDasharray={c}
              strokeDashoffset={c * (1 - fraction)}
              transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
            />
          </Svg>
          <Text style={[styles.time, { color: p.text }]}>{clock(left)}</Text>
        </View>
        {finished && (
          <Text style={{ color: p.pinkText, fontWeight: "700" }}>{t("focusFinished")}</Text>
        )}

        {endsAt === null && paused === null && (
          <View style={{ flexDirection: "row", gap: 8 }}>
            {SESSION_CHOICES.map((m) => (
              <Chip
                key={m}
                label={t("focusMinutes", { n: m })}
                selected={minutes === m}
                onPress={() => setMinutes(m)}
              />
            ))}
          </View>
        )}

        <View style={{ flexDirection: "row", gap: 12 }}>
          {running ? (
            <Pressable
              onPress={pause}
              accessibilityRole="button"
              style={[styles.btn, { backgroundColor: p.fill }]}
            >
              <Text style={{ color: p.text, fontWeight: "800" }}>{t("focusPause")}</Text>
            </Pressable>
          ) : (
            !finished && (
              <Pressable
                onPress={start}
                accessibilityRole="button"
                style={[styles.btn, { backgroundColor: p.accent }]}
              >
                <Text style={{ color: p.onAccent, fontWeight: "800" }}>
                  {paused !== null ? t("focusResume") : t("focusStart")}
                </Text>
              </Pressable>
            )
          )}
          {(endsAt !== null || paused !== null) && (
            <Pressable
              onPress={reset}
              accessibilityRole="button"
              style={[styles.btn, { backgroundColor: p.fill }]}
            >
              <Text style={{ color: p.text, fontWeight: "700" }}>{t("focusReset")}</Text>
            </Pressable>
          )}
        </View>

        {task && (
          <View style={{ alignSelf: "stretch", paddingHorizontal: 20 }}>
            <Subtasks parentId={task.id} today={today} />
          </View>
        )}

        <View style={{ flex: 1 }} />
        <View style={{ flexDirection: "row", gap: 12 }}>
          <Pressable
            onPress={() => router.back()}
            accessibilityRole="button"
            style={[styles.btn, { backgroundColor: p.fill }]}
          >
            <Text style={{ color: p.text, fontWeight: "700" }}>
              {running ? t("focusLeave") : t("close")}
            </Text>
          </Pressable>
          {task && (
            <Pressable
              onPress={() => {
                completeTask(store, task, true, today);
                if (session) keep(null);
                router.back();
              }}
              accessibilityRole="button"
              style={[styles.btn, { backgroundColor: p.pink }]}
            >
              <Text style={{ color: "#121016", fontWeight: "800" }}>{t("focusTaskDone")}</Text>
            </Pressable>
          )}
        </View>
      </View>
    </PaletteOverride>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: "center", gap: 14, paddingHorizontal: 20 },
  ring: { width: SIZE, height: SIZE, alignItems: "center", justifyContent: "center" },
  time: { position: "absolute", fontSize: 54, fontWeight: "300", fontVariant: ["tabular-nums"] },
  btn: {
    height: 48,
    paddingHorizontal: 26,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
});
