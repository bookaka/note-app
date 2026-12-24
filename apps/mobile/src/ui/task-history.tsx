/** The last weeks of a repeating task: a small grid of days (Monday first), done or missed. */
import { StyleSheet, View } from "react-native";
import { useT } from "../store/provider";
import { longDate, weekdayShort } from "../tasks/format";
import { taskHistory, type DayState } from "../tasks/history";
import type { Task } from "../tasks/model";
import { Icon } from "./icon";
import { Text } from "./text";
import { usePalette } from "./theme";

const DAY_LABEL = {
  done: "historyDone",
  missed: "historyMissed",
  today: "historyToday",
} as const satisfies Partial<Record<DayState, string>>;

export function TaskHistory({ task, today }: { task: Task; today: string }) {
  const p = usePalette();
  const { t, lang } = useT();
  const h = taskHistory(task, today);
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: 13, color: p.textMuted, paddingLeft: 4 }}>{t("historyTitle")}</Text>
      {h.total === 0 ? (
        <Text style={{ color: p.textMuted, paddingLeft: 4 }}>{t("historyNone")}</Text>
      ) : (
        <>
          <View style={styles.week} importantForAccessibility="no-hide-descendants">
            {h.weeks[0]!.map((d) => (
              <View key={d.day} style={styles.cell}>
                <Text style={{ fontSize: 11, color: p.textFaint }}>
                  {weekdayShort(lang, d.day)}
                </Text>
              </View>
            ))}
          </View>
          {h.weeks.map((week) => (
            <View key={week[0]!.day} style={styles.week}>
              {week.map((d) => (
                <View
                  key={d.day}
                  style={styles.cell}
                  accessible={d.state !== "off"}
                  accessibilityLabel={
                    d.state === "off"
                      ? undefined
                      : `${longDate(lang, d.day)}: ${t(DAY_LABEL[d.state])}`
                  }
                >
                  <View
                    style={[
                      styles.day,
                      d.state === "done" && { backgroundColor: p.accent },
                      d.state === "missed" && { backgroundColor: p.fill },
                      d.state === "today" && { borderWidth: 1.5, borderColor: p.accent },
                    ]}
                  >
                    {d.state === "done" ? (
                      <Icon name="check" size={14} color={p.onAccent} />
                    ) : (
                      <Text
                        style={{
                          fontSize: 12,
                          color: d.state === "off" ? p.textFaint : p.textMuted,
                        }}
                      >
                        {Number(d.day.slice(8))}
                      </Text>
                    )}
                  </View>
                </View>
              ))}
            </View>
          ))}
          <Text style={{ fontSize: 13, color: p.textMuted, paddingLeft: 4 }}>
            {t("historyRecent", { n: h.recent })} · {t("historyTotal", { n: h.total })}
          </Text>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  week: { flexDirection: "row" },
  cell: { flex: 1, alignItems: "center" },
  day: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
});
