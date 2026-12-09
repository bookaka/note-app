/**
 * Search (P14): notes (title, text, tags, file names, text in images) and tasks, in one field. The
 * microphone takes the voice commands of before: "find …", "read note …", "new note …".
 */
import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NoteRow } from "../../src/components/note-row";
import { errorKey } from "../../src/errors";
import { useStore, useStoreQuery, useT } from "../../src/store/provider";
import {
  hasOperators,
  noResultActions,
  noteMatches,
  OPERATORS,
  parseSearchQuery,
  taskMatches,
  wantsNotes,
  wantsTasks,
} from "../../src/search-query";
import { taskIntent, tasksFor, type TaskIntent } from "../../src/tasks/intent";
import { useRecall } from "../../src/sync/use-recall";
import { useTasks } from "../../src/tasks/use-tasks";
import { parseVoiceCommand } from "../../src/voice/commands";
import { useVoice } from "../../src/voice/use-voice";
import { Glass } from "../../src/ui/glass";
import { Icon } from "../../src/ui/icon";
import { Card, Chip, Divider, EmptyState, Screen, SectionLabel, Title } from "../../src/ui/kit";
import type { MessageKey } from "../../src/i18n";
import { BAR_SPACE } from "../../src/ui/tab-bar";
import { TaskRow } from "../../src/ui/task-row";
import { Text, TextInput } from "../../src/ui/text";
import { usePullRefresh } from "../../src/ui/pull-refresh";
import { usePalette } from "../../src/ui/theme";

/** The words on the filter chips: people read "Pinned", the search still gets "is:pinned". */
const OPERATOR_LABEL: Record<(typeof OPERATORS)[number], MessageKey> = {
  "is:pinned": "filterPinned",
  "is:task": "filterTasks",
  "is:note": "filterNotes",
  "is:open": "filterOpen",
  "is:done": "filterDone",
  "after:": "filterAfter",
  "before:": "filterBefore",
  "#": "filterTag",
};

export default function SearchScreen() {
  const { t } = useT();
  const p = usePalette();
  const refresh = usePullRefresh();
  const store = useStore();
  const voice = useVoice();
  const insets = useSafeAreaInsets();
  const { tasks, today } = useTasks();
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 150);
    return () => clearTimeout(timer);
  }, [text]);

  const parsed = useMemo(() => parseSearchQuery(query), [query]);
  const active = parsed.text !== "" || hasOperators(parsed);
  const notes = useStoreQuery((s) => {
    if (!active || !wantsNotes(parsed)) return [];
    const base =
      parsed.text !== "" ? s.search(parsed.text).map((h) => h.note) : s.listNotes({ kind: "all" });
    return base.filter((n) => noteMatches(n, parsed));
  });
  const found = useMemo(
    () => (active && wantsTasks(parsed) ? tasks.filter((x) => taskMatches(x, parsed)) : []),
    [tasks, parsed, active],
  );

  // "what do I need to do today": answered from the task list on this device
  const intent = useMemo(
    () => (query === "" || hasOperators(parsed) ? null : taskIntent(parsed.text, today)),
    [query, parsed, today],
  );
  const intentHits = useMemo(
    () => (intent ? tasksFor(intent, tasks, today) : []),
    [intent, tasks, today],
  );
  // "what did I note about the rent": answered by the server from the meaning of your notes
  const { result: meaning, loading: asking } = useRecall(query);

  const command = () =>
    voice.listen((spoken) => {
      const c = parseVoiceCommand(spoken);
      if (!c) {
        Alert.alert(t("voiceUnknownCommand"));
        return;
      }
      if (c.kind === "find") {
        setText(c.query);
        return;
      }
      if (c.kind === "read") {
        const hit = store.search(c.query)[0];
        if (!hit) Alert.alert(t("voiceNoNote", { query: c.query }));
        else router.push(`/note/${hit.note.id}?read=1`);
        return;
      }
      try {
        const note = store.createNote({ title: c.title });
        router.push(`/note/${note.id}`);
      } catch (e) {
        Alert.alert(t(errorKey(e)));
      }
    });

  return (
    <Screen>
      <ScrollView
        refreshControl={refresh}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingTop: insets.top + 14,
          paddingBottom: BAR_SPACE + 20,
          paddingHorizontal: 20,
          gap: 12,
        }}
        showsVerticalScrollIndicator={false}
      >
        <Title>{t("tabSearch")}</Title>
        <Glass radius={23} style={{ height: 46 }}>
          <View style={styles.field}>
            <Icon name="search" size={17} color={p.textMuted} />
            <TextInput
              style={styles.input}
              value={text}
              onChangeText={setText}
              placeholder={t("searchEverything")}
              returnKeyType="search"
              accessibilityLabel={t("tabSearch")}
            />
            {text !== "" && (
              <Pressable onPress={() => setText("")} hitSlop={8} accessibilityLabel={t("clear")}>
                <Icon name="x-circle" size={17} color={p.textFaint} />
              </Pressable>
            )}
            <Pressable
              onPress={() => (voice.listening ? voice.stop() : command())}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t("voiceCommand")}
            >
              <Icon name="mic" size={18} color={voice.listening ? p.danger : p.textMuted} />
            </Pressable>
          </View>
        </Glass>
        {voice.listening && (
          <Text style={{ color: p.textMuted, fontStyle: "italic" }}>
            {voice.heard || t("listening")}
          </Text>
        )}

        {query === "" && (
          <>
            <EmptyState icon="search" title={t("searchTitle")} hint={t("searchHint")} />
            <Text style={{ color: p.textMuted, textAlign: "center", fontSize: 13 }}>
              {t("searchOperators")}
            </Text>
            <View
              style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" }}
            >
              {OPERATORS.map((op) => (
                <Chip
                  key={op}
                  label={t(OPERATOR_LABEL[op])}
                  selected={false}
                  onPress={() =>
                    setText(
                      (cur) =>
                        `${cur}${cur === "" || cur.endsWith(" ") ? "" : " "}${op}${op === "#" ? "" : " "}`,
                    )
                  }
                />
              ))}
            </View>
          </>
        )}
        {active &&
          found.length === 0 &&
          notes.length === 0 &&
          intent === null &&
          !asking &&
          (meaning?.hits.length ?? 0) === 0 && (
            <>
              <Text style={{ color: p.textMuted, textAlign: "center", marginTop: 32 }}>
                {parsed.text !== "" ? t("noResultsFor", { q: parsed.text }) : t("noResults")}
              </Text>
              <View style={{ gap: 8, alignItems: "center" }}>
                {noResultActions(parsed).map((a) => (
                  <Chip
                    key={a}
                    selected={false}
                    label={
                      a === "clear"
                        ? t("clearFilters")
                        : a === "note"
                          ? t("createNoteNamed", { q: parsed.text })
                          : t("addTaskNamed", { q: parsed.text })
                    }
                    onPress={() => {
                      if (a === "clear") setText(parsed.text);
                      else if (a === "note")
                        router.push(`/note/${store.createNote({ title: parsed.text }).id}`);
                      else {
                        store.createTask({ title: parsed.text, day: today });
                        router.navigate("/");
                      }
                    }}
                  />
                ))}
              </View>
            </>
          )}

        {intent !== null && (
          <View style={{ gap: 8 }}>
            <SectionLabel>{t(intentLabel(intent))}</SectionLabel>
            <Card>
              {intentHits.length === 0 ? (
                <Text style={{ color: p.textMuted, padding: 16 }}>{t("intentNothing")}</Text>
              ) : (
                intentHits.slice(0, 30).map(({ task, day }, i) => (
                  <View key={`${task.id}-${day}`}>
                    {i > 0 && <Divider />}
                    <TaskRow task={task} today={today} showDay={intent.kind !== "today"} />
                  </View>
                ))
              )}
            </Card>
          </View>
        )}
        {found.length > 0 && (
          <View style={{ gap: 8 }}>
            <SectionLabel>{t("groupTasks")}</SectionLabel>
            <Card>
              {found.slice(0, 20).map((task, i) => (
                <View key={task.id}>
                  {i > 0 && <Divider />}
                  <TaskRow task={task} today={today} showDay />
                </View>
              ))}
            </Card>
          </View>
        )}
        {notes.length > 0 && (
          <View style={{ gap: 8 }}>
            <SectionLabel>{t("tabNotes")}</SectionLabel>
            <Card>
              {notes.map((n, i) => (
                <View key={n.id}>
                  {i > 0 && <Divider inset={16} />}
                  <NoteRow note={n} />
                </View>
              ))}
            </Card>
          </View>
        )}
        {(asking || (meaning?.hits.length ?? 0) > 0) && (
          <View style={{ gap: 8 }}>
            <SectionLabel>{t("recallMeaning")}</SectionLabel>
            {meaning?.when && (
              <Text style={{ color: p.textMuted, fontSize: 12.5 }}>
                {t("recallWhen", { label: meaning.when.label })}
              </Text>
            )}
            {meaning?.mode === "words" && (
              <Text style={{ color: p.textMuted, fontSize: 12.5 }}>{t("recallWordsOnly")}</Text>
            )}
            {asking && meaning === null && <ActivityIndicator />}
            {(meaning?.hits.length ?? 0) > 0 && (
              <Card>
                {meaning?.hits.map((h, i) => (
                  <View key={h.note_id}>
                    {i > 0 && <Divider inset={16} />}
                    <Pressable
                      onPress={() => router.push(`/note/${h.note_id}`)}
                      accessibilityRole="link"
                      style={styles.hit}
                    >
                      <Text style={{ fontWeight: "700", fontSize: 15 }} numberOfLines={1}>
                        {h.title || t("untitled")}
                      </Text>
                      <Text style={{ color: p.textMuted, fontSize: 12 }}>
                        {new Date(h.updated_at).toLocaleDateString()}
                        {h.passages.length > 1
                          ? ` · ${t("recallPassages", { n: h.passages.length })}`
                          : ""}
                      </Text>
                      {h.passages.slice(0, 2).map((ps) => (
                        <Text
                          key={ps.seq}
                          style={{ color: p.text, fontSize: 13.5, lineHeight: 19 }}
                          numberOfLines={3}
                        >
                          {ps.heading !== "" ? `${ps.heading}: ` : ""}
                          {ps.text}
                        </Text>
                      ))}
                    </Pressable>
                  </View>
                ))}
              </Card>
            )}
            {(meaning?.hits.length ?? 0) > 0 && (
              <Chip
                selected={false}
                label={t("recallAsk")}
                onPress={() => router.push({ pathname: "/ask", params: { q: query } })}
              />
            )}
          </View>
        )}
      </ScrollView>
    </Screen>
  );
}

function intentLabel(intent: TaskIntent) {
  switch (intent.kind) {
    case "today":
      return "intentToday" as const;
    case "overdue":
      return "intentOverdue" as const;
    case "day":
      return intent.word === "tomorrow"
        ? ("intentTomorrow" as const)
        : ("intentYesterday" as const);
    case "week":
      return intent.word === "this" ? ("intentThisWeek" as const) : ("intentNextWeek" as const);
  }
}

const styles = StyleSheet.create({
  field: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16 },
  input: { flex: 1, fontSize: 15, paddingVertical: 0 },
  hit: { paddingHorizontal: 16, paddingVertical: 12, gap: 4 },
});
