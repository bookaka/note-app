/**
 * Reminders of a note (P10), on this device: quick preset times or a picked time, with an optional
 * repeat; the note's reminders with a way to remove each. The notification permission is asked at
 * the first reminder only.
 */
import DateTimePicker, { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "../../../src/ui/text";
import { ensureNotificationPermission } from "../../../src/expo-reminders";
import { presetTimes } from "../../../src/reminders";
import type { Repeat } from "../../../src/store/reminders";
import { ReminderInPastError } from "../../../src/store/reminders";
import { useStore, useStoreQuery, useT } from "../../../src/store/provider";

const REPEATS: Repeat[] = ["none", "daily", "weekly"];

export default function RemindScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const store = useStore();
  const { t, date, lang } = useT();
  const reminders = useStoreQuery((s) => s.noteReminders(id));
  const [repeat, setRepeat] = useState<Repeat>("none");
  const [picking, setPicking] = useState<Date | null>(null); // iOS inline picker

  const when = (ms: number) => {
    const clock = new Date(ms).toLocaleTimeString(lang === "vi" ? "vi-VN" : "en-GB", {
      hour: "2-digit",
      minute: "2-digit",
    });
    return `${date(ms)} ${clock}`;
  };
  const repeatLabel = (r: Repeat) =>
    r === "daily" ? t("repeatDaily") : r === "weekly" ? t("repeatWeekly") : t("repeatNone");

  const add = async (at: Date) => {
    if (!(await ensureNotificationPermission(t("remindersChannel")))) {
      Alert.alert(t("notificationsDenied"));
      return;
    }
    try {
      store.addReminder({ noteId: id, at: at.getTime(), repeat });
      setPicking(null);
    } catch (e) {
      Alert.alert(e instanceof ReminderInPastError ? t("reminderInPast") : t("somethingWentWrong"));
    }
  };

  const pick = () => {
    const start = new Date(Date.now() + 60 * 60 * 1000);
    if (Platform.OS !== "android") {
      setPicking(start);
      return;
    }
    // Android shows a date dialog, then a time dialog.
    DateTimePickerAndroid.open({
      value: start,
      mode: "date",
      minimumDate: new Date(),
      onChange: (e, day) => {
        if (e.type !== "set" || !day) return;
        DateTimePickerAndroid.open({
          value: day,
          mode: "time",
          is24Hour: true,
          onChange: (e2, time) => {
            if (e2.type === "set" && time) void add(time);
          },
        });
      },
    });
  };

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Stack.Screen options={{ title: t("remindMe") }} />
      <Text style={styles.hint}>{t("remindersLocal")}</Text>

      <View style={styles.chips}>
        {REPEATS.map((r) => (
          <Pressable
            key={r}
            style={[styles.chip, repeat === r && styles.chipOn]}
            onPress={() => setRepeat(r)}
            accessibilityRole="radio"
            accessibilityState={{ selected: repeat === r }}
          >
            <Text style={repeat === r ? styles.chipOnText : undefined}>{repeatLabel(r)}</Text>
          </Pressable>
        ))}
      </View>

      {presetTimes(new Date()).map((p) => (
        <Pressable
          key={p.key}
          style={styles.row}
          onPress={() => void add(p.at)}
          accessibilityRole="button"
        >
          <Text>{t(p.key)}</Text>
          <Text style={styles.meta}>{when(p.at.getTime())}</Text>
        </Pressable>
      ))}
      <Pressable style={styles.row} onPress={pick} accessibilityRole="button">
        <Text>{t("pickTime")}</Text>
      </Pressable>
      {picking && (
        <View>
          <DateTimePicker
            value={picking}
            mode="datetime"
            display="inline"
            minimumDate={new Date()}
            onChange={(_e, d) => d && setPicking(d)}
          />
          <Pressable
            style={styles.button}
            onPress={() => void add(picking)}
            accessibilityRole="button"
          >
            <Text style={styles.buttonText}>{t("setReminder")}</Text>
          </Pressable>
        </View>
      )}

      {reminders.length > 0 && <Text style={styles.section}>{t("remindersOfNote")}</Text>}
      {reminders.map((r) => (
        <View key={r.id} style={styles.row}>
          <View style={styles.grow}>
            <Text>{when(r.at)}</Text>
            <Text style={styles.meta}>{repeatLabel(r.repeat)}</Text>
          </View>
          <Pressable
            onPress={() => store.removeReminder(r.id)}
            accessibilityRole="button"
            hitSlop={8}
          >
            <Text style={styles.remove}>{t("remove")}</Text>
          </Pressable>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: 16, gap: 4 },
  hint: { opacity: 0.6, marginBottom: 8 },
  chips: { flexDirection: "row", gap: 8, marginBottom: 8 },
  chip: {
    borderWidth: 1,
    borderColor: "#c7c7cc",
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  chipOn: { backgroundColor: "#3b6cff", borderColor: "#3b6cff" },
  chipOnText: { color: "white" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
  },
  grow: { flex: 1 },
  meta: { fontSize: 12, opacity: 0.6 },
  section: { marginTop: 16, fontWeight: "600" },
  remove: { color: "#c62828" },
  button: {
    backgroundColor: "#3b6cff",
    borderRadius: 8,
    padding: 12,
    alignItems: "center",
    marginTop: 8,
  },
  buttonText: { color: "white", fontWeight: "600" },
});
