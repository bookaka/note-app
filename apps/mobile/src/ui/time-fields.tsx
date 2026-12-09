/**
 * The "when" of a task (P14): the day, the start and end time, the repeat and the reminder before
 * the start. Used by quick add, the task sheet and the checklist-item scheduler. The rules for
 * keeping the fields consistent are in tasks/edit.ts.
 */
import DateTimePicker, { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "./text";
import { useStoreQuery, useT } from "../store/provider";
import { addDays, minutesOf, parseDay, timeLabel, toDay } from "../tasks/dates";
import {
  defaultRemind,
  setDay,
  setEnd,
  setRemind,
  setRepeat,
  setStart,
  type TimeValue,
} from "../tasks/edit";
import { relativeDay, weekdayName } from "../tasks/format";
import type { Repeat } from "../tasks/model";
import { Icon } from "./icon";
import { Card, Chip, Divider } from "./kit";
import { remindText } from "./task-row";
import { usePalette } from "./theme";

const REMIND = [null, 0, 5, 15, 60, 1440] as const;
const REPEATS: Repeat[] = ["none", "daily", "weekdays", "weekly", "monthly"];
const REPEAT_LABEL = {
  none: "repeatNone",
  daily: "repeatDaily",
  weekdays: "repeatWeekdays",
  weekly: "repeatWeekly",
  monthly: "repeatMonthly",
} as const;

export function TimeFields({
  value,
  onChange,
  today,
}: {
  value: TimeValue;
  onChange: (v: TimeValue) => void;
  today: string;
}) {
  const p = usePalette();
  const { t, lang } = useT();
  const remind = defaultRemind(useStoreQuery((s) => s.getSetting("defaultRemind")));
  const [picker, setPicker] = useState<null | "start" | "end" | "day">(null);

  const dateOf = (min: number) => {
    const d = new Date();
    d.setHours(Math.floor(min / 60), min % 60, 0, 0);
    return d;
  };
  const applyTime = (which: "start" | "end", min: number) =>
    onChange(which === "start" ? setStart(value, min, today, remind) : setEnd(value, min));

  const pickTime = (which: "start" | "end") => {
    const initial =
      which === "start"
        ? (value.startMin ?? Math.min(1380, (Math.floor(minutesOf(new Date()) / 30) + 1) * 30))
        : (value.endMin ?? Math.min(1439, (value.startMin ?? 540) + 60));
    if (Platform.OS === "android") {
      DateTimePickerAndroid.open({
        value: dateOf(initial),
        mode: "time",
        is24Hour: lang === "vi",
        onChange: (e, d) => {
          if (e.type === "set" && d) applyTime(which, minutesOf(d));
        },
      });
    } else {
      setPicker(picker === which ? null : which);
      if (picker !== which && which === "start" && value.startMin === null)
        applyTime("start", initial);
      if (picker !== which && which === "end" && value.endMin === null) applyTime("end", initial);
    }
  };

  const pickDay = () => {
    const initial = parseDay(value.day ?? today);
    if (Platform.OS === "android") {
      DateTimePickerAndroid.open({
        value: initial,
        mode: "date",
        onChange: (e, d) => {
          if (e.type === "set" && d) onChange(setDay(value, toDay(d)));
        },
      });
    } else {
      setPicker(picker === "day" ? null : "day");
    }
  };

  const quick = [today, addDays(today, 1), addDays(today, 2)];
  const custom = value.day !== null && !quick.includes(value.day);
  const timeRow = (label: string, min: number | null, which: "start" | "end", enabled: boolean) => (
    <Pressable
      onPress={() => enabled && pickTime(which)}
      accessibilityRole="button"
      accessibilityState={{ disabled: !enabled }}
      style={[styles.row, { opacity: enabled ? 1 : 0.4 }]}
    >
      <Text style={{ fontSize: 15, color: p.text }}>{label}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View
          style={{
            backgroundColor: min !== null ? p.accentSoft : p.fill,
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 4,
          }}
        >
          <Text
            style={{
              fontSize: 15,
              fontWeight: "600",
              color: min !== null ? p.accent : p.textFaint,
            }}
          >
            {min !== null ? timeLabel(min, lang) : t("notSet")}
          </Text>
        </View>
        {which === "end" && min !== null && (
          <Pressable
            onPress={() => onChange(setEnd(value, null))}
            hitSlop={10}
            accessibilityLabel={t("remove")}
          >
            <Icon name="x" size={16} color={p.textFaint} />
          </Pressable>
        )}
      </View>
    </Pressable>
  );

  return (
    <View style={{ gap: 14 }}>
      <View style={styles.chips}>
        {quick.map((d, i) => (
          <Chip
            key={d}
            label={i === 2 ? weekdayName(lang, d) : relativeDay(lang, d, today)}
            selected={value.day === d}
            onPress={() => onChange(setDay(value, value.day === d ? null : d))}
          />
        ))}
        {custom && <Chip label={relativeDay(lang, value.day!, today)} selected onPress={pickDay} />}
        <Pressable
          onPress={pickDay}
          accessibilityRole="button"
          accessibilityLabel={t("pickDay")}
          style={[styles.iconChip, { backgroundColor: p.fill }]}
        >
          <Icon name="calendar" size={16} color={p.text} />
        </Pressable>
      </View>
      {Platform.OS === "ios" && picker === "day" && (
        <DateTimePicker
          value={parseDay(value.day ?? today)}
          mode="date"
          display="inline"
          onChange={(_e, d) => d && onChange(setDay(value, toDay(d)))}
        />
      )}

      <Card>
        {timeRow(t("startLabel"), value.startMin, "start", true)}
        {Platform.OS === "ios" && picker === "start" && value.startMin !== null && (
          <DateTimePicker
            value={dateOf(value.startMin)}
            mode="time"
            display="spinner"
            is24Hour={lang === "vi"}
            onChange={(_e, d) => d && applyTime("start", minutesOf(d))}
          />
        )}
        <Divider inset={14} />
        {timeRow(t("endLabel"), value.endMin, "end", value.startMin !== null)}
        {Platform.OS === "ios" && picker === "end" && value.endMin !== null && (
          <DateTimePicker
            value={dateOf(value.endMin)}
            mode="time"
            display="spinner"
            is24Hour={lang === "vi"}
            onChange={(_e, d) => d && applyTime("end", minutesOf(d))}
          />
        )}
      </Card>

      <View style={{ gap: 8 }}>
        <Text style={{ fontSize: 13, color: p.textMuted, paddingLeft: 4 }}>{t("repeatLabel")}</Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.line}
        >
          {REPEATS.map((r) => (
            <Chip
              key={r}
              label={t(REPEAT_LABEL[r])}
              selected={value.repeat === r}
              onPress={() => onChange(setRepeat(value, r, today))}
            />
          ))}
        </ScrollView>
      </View>

      <View style={{ gap: 8, opacity: value.startMin !== null ? 1 : 0.4 }}>
        <Text style={{ fontSize: 13, color: p.textMuted, paddingLeft: 4 }}>
          {t("remindBefore")}
        </Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.line}
        >
          {REMIND.map((m) => (
            <Chip
              key={String(m)}
              label={m === null ? t("remindNone") : remindText(t, m)}
              selected={value.remindMin === m}
              onPress={() => value.startMin !== null && onChange(setRemind(value, m))}
            />
          ))}
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" },
  /** One scrolling line of chips: a long list does not take five rows of the sheet. */
  line: { flexDirection: "row", gap: 6, alignItems: "center", paddingRight: 8 },
  iconChip: {
    width: 36,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 12,
    paddingHorizontal: 14,
  },
});
