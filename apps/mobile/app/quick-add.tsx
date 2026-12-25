/**
 * Quick add (P14): one line becomes a task. "gọi khách mai 9h-10h #công-việc !" is read as it is
 * typed (Vietnamese or English) and the parts it understood are highlighted and summarised below;
 * the details can be edited by hand. A reminder is set before the start, by default.
 */
import { router, useLocalSearchParams } from "expo-router";
import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useState } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../src/ui/text";
import { errorKey } from "../src/errors";
import { ensureNotificationPermission } from "../src/expo-reminders";
import { useStore, useStoreQuery, useT } from "../src/store/provider";
import { rangeLabel } from "../src/tasks/dates";
import { defaultRemind, type TimeValue } from "../src/tasks/edit";
import { relativeDay } from "../src/tasks/format";
import { parseQuickAdd, stripSpans, type SpanKind } from "../src/tasks/parse";
import { splitTasks } from "../src/tasks/split";
import { useClock } from "../src/tasks/use-tasks";
import { useVoice } from "../src/voice/use-voice";
import { Icon } from "../src/ui/icon";
import { Sheet } from "../src/ui/sheet";
import { TimeFields } from "../src/ui/time-fields";
import { remindText } from "../src/tasks/badges";
import { usePalette } from "../src/ui/theme";

export default function QuickAddSheet() {
  const p = usePalette();
  const { t, lang } = useT();
  const store = useStore();
  const voice = useVoice();
  const { today } = useClock();
  const remind = defaultRemind(useStoreQuery((s) => s.getSetting("defaultRemind")));
  const {
    day: presetDay,
    text: presetText,
    voice: byVoice,
  } = useLocalSearchParams<{ day?: string; text?: string; voice?: string }>();
  const [text, setText] = useState(presetText ?? "");
  const [manual, setManual] = useState<TimeValue | null>(null);
  const [priority, setPriority] = useState<boolean | null>(null);
  const [details, setDetails] = useState(false);
  /** The day that came with the screen (from the calendar) was taken off by hand. */
  const [presetCleared, setPresetCleared] = useState(false);
  const parsed = useMemo(() => parseQuickAdd(text, today), [text, today]);
  const listen = () => voice.listen((spoken) => setText((old) => `${old} ${spoken}`.trim()));
  // The widget's microphone opens this sheet already listening.
  useEffect(() => {
    if (byVoice === "1") listen();
  }, [byVoice]);

  const value: TimeValue = manual ?? {
    day: parsed.day ?? (presetCleared ? null : (presetDay ?? null)),
    startMin: parsed.startMin,
    endMin: parsed.endMin,
    remindMin: parsed.startMin !== null ? remind : null,
    repeat: parsed.repeat,
  };
  const important = priority ?? parsed.priority;
  const canAdd = parsed.title !== "";

  // a long line, as speech gives, can hold several tasks ("... rồi ..."): offer one task for each
  const parts = useMemo(() => splitTasks(text), [text]);
  const addMany = () => {
    try {
      for (const part of parts) {
        const one = parseQuickAdd(part, today);
        if (one.title === "") continue;
        const day = one.day ?? presetDay ?? null;
        store.createTask({
          title: one.title,
          day,
          startMin: one.startMin,
          endMin: one.endMin,
          remindMin: one.startMin !== null ? remind : null,
          repeat: one.repeat,
          list: one.list,
          priority: one.priority,
        });
      }
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => undefined,
      );
      router.back();
    } catch (e) {
      Alert.alert(t(errorKey(e)));
    }
  };

  const submit = () => {
    if (!canAdd) return;
    try {
      const task = store.createTask({
        title: parsed.title,
        ...value,
        list: parsed.list,
        priority: important,
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => undefined,
      );
      if (task.remindMin !== null) {
        void ensureNotificationPermission(t("remindersChannel")).then((ok) => {
          if (!ok) Alert.alert(t("notificationsOffTask"));
        });
      }
      router.back();
    } catch (e) {
      Alert.alert(t(errorKey(e)));
    }
  };

  // The input shows what was understood in color; the text itself is unchanged.
  const pieces: { key: string; text: string; tint?: string }[] = [];
  let at = 0;
  for (const s of parsed.spans) {
    if (s.start > at) pieces.push({ key: `t${at}`, text: parsed.text.slice(at, s.start) });
    pieces.push({
      key: `s${s.start}`,
      text: parsed.text.slice(s.start, s.end),
      tint: s.kind === "priority" ? p.danger : s.kind === "list" ? p.violetText : p.pinkText,
    });
    at = s.end;
  }
  if (at < parsed.text.length) pieces.push({ key: `t${at}`, text: parsed.text.slice(at) });

  /** A chip's "x": what came from the words leaves the words; what was set by hand is cleared. */
  const removeChip = (kinds: SpanKind[]) => {
    setText(stripSpans(parsed, kinds));
    if (manual !== null) {
      setManual({
        ...manual,
        ...(kinds.includes("date") ? { day: null } : {}),
        ...(kinds.includes("time") ? { startMin: null, endMin: null, remindMin: null } : {}),
        ...(kinds.includes("repeat") ? { repeat: "none" as const } : {}),
      });
    }
  };
  const clearWhen = () => {
    removeChip(["date", "time"]);
    if (manual === null) setPresetCleared(true);
  };

  const when = [
    value.day !== null ? relativeDay(lang, value.day, today) : "",
    rangeLabel(value, lang),
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <Sheet onClose={() => router.back()} scroll>
      <View style={styles.inputRow}>
        <View style={[styles.circle, { borderColor: p.textFaint }]} />
        <TextInput
          autoFocus
          style={[styles.input, { color: p.text }]}
          placeholder={t("taskTitlePlaceholder")}
          placeholderTextColor={p.textFaint}
          returnKeyType="done"
          autoCorrect={false}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="none"
          onSubmitEditing={submit}
          onChangeText={setText}
          accessibilityLabel={t("quickAddTitle")}
        >
          {pieces.map((s) => (
            <Text key={s.key} style={s.tint ? { color: s.tint, fontWeight: "600" } : undefined}>
              {s.text}
            </Text>
          ))}
        </TextInput>
        <Pressable
          onPress={listen}
          accessibilityRole="button"
          accessibilityLabel={t("dictate")}
          hitSlop={8}
        >
          <Icon name="mic" size={20} color={voice.listening ? p.danger : p.textMuted} />
        </Pressable>
      </View>

      {parts.length > 1 && (
        <Pressable
          onPress={addMany}
          accessibilityRole="button"
          style={[styles.chip, { backgroundColor: p.fill, alignSelf: "flex-start" }]}
        >
          <Icon name="plus" size={14} color={p.text} />
          <Text style={{ fontSize: 13, fontWeight: "600", color: p.text }}>
            {t("quickAddMany", { count: parts.length })}
          </Text>
        </Pressable>
      )}

      {text.trim() === "" && (
        <Text style={{ fontSize: 13, color: p.textFaint }}>{t("quickAddHint")}</Text>
      )}

      <View style={styles.chips}>
        <Pressable
          onPress={() => {
            if (!details && manual === null) setManual(value);
            setDetails(!details);
          }}
          accessibilityRole="button"
          style={[styles.chip, { backgroundColor: when !== "" ? p.accent : p.fill }]}
        >
          <Icon name="calendar" size={14} color={when !== "" ? p.onAccent : p.textMuted} />
          <Text
            style={{
              fontSize: 13,
              fontWeight: "600",
              color: when !== "" ? p.onAccent : p.textMuted,
            }}
          >
            {when !== "" ? when : t("pickDay")}
          </Text>
          {when !== "" && (
            <Pressable
              onPress={clearWhen}
              accessibilityRole="button"
              accessibilityLabel={t("chipRemove")}
              hitSlop={8}
            >
              <Icon name="x" size={14} color={p.onAccent} />
            </Pressable>
          )}
        </Pressable>
        {value.remindMin !== null && (
          <View style={[styles.chip, { backgroundColor: p.fill }]}>
            <Icon name="bell" size={14} color={p.textMuted} />
            <Text style={{ fontSize: 13, color: p.textMuted }}>
              {remindText(t, value.remindMin)}
            </Text>
          </View>
        )}
        {value.repeat !== "none" && (
          <View style={[styles.chip, { backgroundColor: p.fill }]}>
            <Icon name="repeat" size={14} color={p.textMuted} />
            <Text style={{ fontSize: 13, color: p.textMuted }}>
              {value.repeat === "daily" ? t("repeatDaily") : t("repeatWeekly")}
            </Text>
            <Pressable
              onPress={() => removeChip(["repeat"])}
              accessibilityRole="button"
              accessibilityLabel={t("chipRemove")}
              hitSlop={8}
            >
              <Icon name="x" size={14} color={p.textMuted} />
            </Pressable>
          </View>
        )}
        {parsed.list !== "" && (
          <View style={[styles.chip, { backgroundColor: p.fill }]}>
            <Text style={{ fontSize: 13, color: p.textMuted }}>{parsed.list}</Text>
            <Pressable
              onPress={() => removeChip(["list"])}
              accessibilityRole="button"
              accessibilityLabel={t("chipRemove")}
              hitSlop={8}
            >
              <Icon name="x" size={14} color={p.textMuted} />
            </Pressable>
          </View>
        )}
        <Pressable
          onPress={() => setPriority(!important)}
          accessibilityRole="switch"
          accessibilityState={{ checked: important }}
          accessibilityLabel={t("priorityLabel")}
          style={[styles.chip, { backgroundColor: important ? p.accent : p.fill }]}
        >
          <Icon name="flag" size={14} color={important ? p.onAccent : p.textMuted} />
        </Pressable>
      </View>

      {details && manual !== null && (
        <TimeFields value={manual} onChange={setManual} today={today} />
      )}

      <View style={styles.bottom}>
        <Pressable onPress={() => router.back()} accessibilityRole="button" style={{ padding: 10 }}>
          <Text style={{ fontSize: 15, color: p.textMuted }}>{t("cancel")}</Text>
        </Pressable>
        {/* disabled: a quiet outline; ready: pink with an ink edge and a hard ink shadow */}
        <View style={styles.sendWrap}>
          {canAdd && <View style={styles.sendShadow} pointerEvents="none" />}
          <Pressable
            onPress={submit}
            disabled={!canAdd}
            accessibilityRole="button"
            accessibilityLabel={t("addTaskAction")}
            style={[
              styles.send,
              canAdd
                ? { backgroundColor: p.pink, borderWidth: 2, borderColor: "#121016" }
                : { backgroundColor: "transparent", borderWidth: 1.5, borderColor: p.border },
            ]}
          >
            <Icon name="arrow-up" size={20} color={canAdd ? "#121016" : p.textFaint} />
          </Pressable>
        </View>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  sendWrap: { width: 44, height: 44 },
  sendShadow: {
    position: "absolute",
    left: 3,
    top: 3,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#121016",
  },
  inputRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  circle: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.6 },
  input: { flex: 1, fontSize: 18, fontWeight: "500", paddingVertical: 6 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 32,
    paddingHorizontal: 11,
    borderRadius: 16,
  },
  bottom: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
});
