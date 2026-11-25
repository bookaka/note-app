/**
 * Ask AI (P8, R6.AC6): a question about your notes. The notes sent are this device's search hits for
 * the question (synced ones, at most 8); the server reads only those you may read. The answer is
 * shown as plain text, never as links or images (RI10).
 */
import { type Palette, usePalette } from "../src/ui/theme";
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet } from "react-native";
import { Text, TextInput } from "../src/ui/text";
import { useStore, useT } from "../src/store/provider";
import { contextNotes, type AiAnswer } from "../src/sync/ai";
import { useAi } from "../src/sync/use-ai";

export default function AskScreen() {
  const styles = useStyles();
  const { t } = useT();
  const store = useStore();
  const { client, run } = useAi();
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<AiAnswer | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const ask = async () => {
    const q = question.trim();
    if (!q || busy) return;
    const ids = contextNotes(
      store.search(q).map((h) => ({ id: h.note.id, version: h.note.version })),
    );
    setAnswer(null);
    setNotice(null);
    if (ids.length === 0) {
      setNotice(t("aiNoMatches"));
      return;
    }
    setBusy(true);
    setAnswer(await run(() => client.ask(q, ids)).finally(() => setBusy(false)));
  };

  const titles = (answer?.notes_used ?? [])
    .map((id) => store.getNote(id)?.title || t("untitled"))
    .join(", ");

  return (
    <ScrollView contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">
      <TextInput
        style={styles.input}
        value={question}
        onChangeText={setQuestion}
        placeholder={t("aiQuestion")}
        multiline
        maxLength={1000}
        onSubmitEditing={() => void ask()}
      />
      <Pressable
        style={[styles.button, busy && styles.busy]}
        onPress={() => void ask()}
        disabled={busy}
        accessibilityRole="button"
      >
        <Text style={styles.buttonText}>{t("aiAsk")}</Text>
      </Pressable>
      {busy && <ActivityIndicator accessibilityLabel={t("aiThinking")} />}
      {notice !== null && <Text style={styles.meta}>{notice}</Text>}
      {answer !== null && (
        <>
          <Text selectable style={styles.answer}>
            {answer.answer}
          </Text>
          {titles !== "" && <Text style={styles.meta}>{t("aiBasedOn", { titles })}</Text>}
          {answer.truncated && <Text style={styles.meta}>{t("aiTruncated")}</Text>}
          {answer.notes_used.map((id) => (
            <Pressable key={id} onPress={() => router.push(`/note/${id}`)} accessibilityRole="link">
              <Text style={styles.link}>{store.getNote(id)?.title || t("untitled")}</Text>
            </Pressable>
          ))}
        </>
      )}
    </ScrollView>
  );
}

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    screen: { padding: 16, gap: 12 },
    input: {
      borderWidth: 1,
      borderColor: p.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
      minHeight: 64,
      textAlignVertical: "top",
    },
    button: {
      backgroundColor: p.accent,
      borderRadius: 8,
      paddingVertical: 12,
      alignItems: "center",
    },
    busy: { opacity: 0.6 },
    buttonText: { color: p.onAccent, fontWeight: "600" },
    answer: { fontSize: 16, lineHeight: 23 },
    meta: { fontSize: 12, opacity: 0.6 },
    link: { color: p.accent, paddingVertical: 4 },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
