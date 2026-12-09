/**
 * Chat with your notes: questions about what the notes and checklists say. The server finds the
 * passages that bear on the question and sends only those to the AI service, then checks the
 * answer: every point cites a note and quotes it, so what is shown can be opened and verified. When
 * the notes do not hold the answer the chat says so. What the AI adds from its own knowledge is shown
 * apart, marked as not coming from the notes, and only when the person turned that on.
 *
 * `?q=` starts with a question (from the search screen), `?note=<id>` limits it to one note.
 */
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  View,
} from "react-native";
import { type Palette, usePalette } from "../src/ui/theme";
import { Text, TextInput } from "../src/ui/text";
import { Icon } from "../src/ui/icon";
import { EmptyState, Screen } from "../src/ui/kit";
import { useKeyboardCover } from "../src/ui/use-keyboard-cover";
import { useStore, useT } from "../src/store/provider";
import {
  citation,
  MAX_QUESTION_CHARS,
  replyText,
  requestsLeft,
  wireMessages,
  type ChatReply,
  type ChatTurn,
} from "../src/sync/chat";
import { historyScope } from "../src/sync/chat-history";
import { loadConversation, saveConversation } from "../src/sync/chat-history-store";
import { useAi } from "../src/sync/use-ai";

let turnCounter = 0;
const nextId = () => `t${++turnCounter}`;

export default function ChatScreen() {
  const styles = useStyles();
  const p = usePalette();
  const { t } = useT();
  const { ref: box, covered } = useKeyboardCover();
  const store = useStore();
  const { client, run } = useAi();
  const params = useLocalSearchParams<{ q?: string; note?: string }>();
  const noteId = typeof params.note === "string" && params.note !== "" ? params.note : undefined;
  const scoped = noteId ? store.getNote(noteId) : null;

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const scope = historyScope(noteId);
  // what is left of today's cap (read again after each question)
  const [left, setLeft] = useState<number | null>(null);
  const refreshLeft = () =>
    void client
      .status()
      .then((st) => setLeft(st.enabled ? requestsLeft(st.usage) : null))
      .catch(() => undefined);
  useEffect(() => {
    refreshLeft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // the conversation of this scope is kept on the device: shown again when the screen is reopened
  const loaded = useRef(false);
  useEffect(() => {
    let live = true;
    void loadConversation(scope).then((kept) => {
      if (!live) return;
      loaded.current = true;
      // a question brought from search is asked at once, on a fresh conversation
      if (kept.length > 0 && typeof params.q !== "string") setTurns(kept);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  useEffect(() => {
    if (loaded.current) void saveConversation(scope, turns);
  }, [scope, turns]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [allowExtra, setAllowExtra] = useState(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const started = useRef(false);

  const send = async (text: string, extra = allowExtra) => {
    const q = text.trim();
    if (!q || busy) return;
    const asked: ChatTurn[] = [...turns, { id: nextId(), role: "user", text: q }];
    setTurns(asked);
    setInput("");
    setBusy(true);
    const reply = await run(() =>
      client.chat(wireMessages(asked), { noteId, allowExtra: extra }),
    ).finally(() => {
      setBusy(false);
      refreshLeft();
    });
    setTurns((cur) => [
      ...cur,
      reply
        ? { id: nextId(), role: "assistant", text: replyText(reply), reply }
        : { id: nextId(), role: "assistant", text: t("chatFailed"), failed: true },
    ]);
  };

  // a question brought from the search screen is asked once
  useEffect(() => {
    if (started.current || typeof params.q !== "string" || params.q.trim() === "") return;
    started.current = true;
    void send(params.q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.q]);

  const open = (id: string) => router.push(`/note/${id}`);

  return (
    <Screen>
      <View ref={box} style={[styles.flex, { paddingBottom: covered }]}>
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          keyboardVerticalOffset={90}
        >
          <ScrollView
            ref={scroll}
            style={styles.flex}
            contentContainerStyle={styles.screen}
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}
          >
            {scoped && (
              <Text style={styles.meta}>
                {t("chatAboutNote", { title: scoped.title || t("untitled") })}
              </Text>
            )}
            {turns.length === 0 && (
              <View style={styles.empty}>
                <EmptyState icon="message-circle" title={t("chatEmpty")} />
                {(
                  [
                    "chatExample1",
                    "chatExample2",
                    "chatExample3",
                    "chatExample4",
                    "chatExample5",
                  ] as const
                ).map((k) => (
                  <Pressable
                    key={k}
                    style={styles.example}
                    onPress={() => void send(t(k))}
                    accessibilityRole="button"
                  >
                    <Text style={styles.exampleText}>{t(k)}</Text>
                    <Icon name="arrow-up-right" size={16} color={p.textMuted} />
                  </Pressable>
                ))}
              </View>
            )}
            {turns.map((turn) =>
              turn.role === "user" ? (
                <View key={turn.id} style={styles.userBubble}>
                  <Text selectable style={styles.userText}>
                    {turn.text}
                  </Text>
                </View>
              ) : (
                <Answer
                  key={turn.id}
                  turn={turn}
                  styles={styles}
                  onOpen={open}
                  extraAllowed={allowExtra}
                  onTryExtra={() => {
                    const q = [...turns].reverse().find((x) => x.role === "user")?.text;
                    if (q) {
                      setAllowExtra(true);
                      void send(q, true);
                    }
                  }}
                />
              ),
            )}
            {busy && <ActivityIndicator accessibilityLabel={t("aiThinking")} />}
          </ScrollView>

          <View style={styles.bar}>
            <View style={styles.extraRow}>
              <View style={styles.flex}>
                <Text style={styles.extraTitle}>{t("chatAllowExtra")}</Text>
                <Text style={styles.metaSmall}>{t("chatAllowExtraHint")}</Text>
              </View>
              <Switch
                value={allowExtra}
                onValueChange={setAllowExtra}
                trackColor={{ true: p.pink }}
                accessibilityLabel={t("chatAllowExtra")}
              />
            </View>
            <View style={styles.inputRow}>
              <TextInput
                style={styles.input}
                value={input}
                onChangeText={setInput}
                placeholder={t("chatPlaceholder")}
                multiline
                maxLength={MAX_QUESTION_CHARS}
                onSubmitEditing={() => void send(input)}
              />
              <Pressable
                style={[styles.send, (busy || input.trim() === "") && styles.sendOff]}
                onPress={() => void send(input)}
                disabled={busy || input.trim() === ""}
                accessibilityRole="button"
                accessibilityLabel={t("chatSend")}
              >
                <Icon name="arrow-up" size={20} color={p.onAccent} />
              </Pressable>
            </View>
            {left !== null && (
              <Text style={styles.metaSmall}>
                {left === 0
                  ? t("chatLeftNone")
                  : left === 1
                    ? t("chatLeftOne")
                    : t("chatLeftToday", { count: left })}
              </Text>
            )}
            {turns.length > 0 && (
              <Pressable
                onPress={() => {
                  setTurns([]);
                  setAllowExtra(false);
                }}
                accessibilityRole="button"
              >
                <Text style={styles.link}>{t("chatNew")}</Text>
              </Pressable>
            )}
          </View>
        </KeyboardAvoidingView>
      </View>
    </Screen>
  );
}

function Answer({
  turn,
  styles,
  onOpen,
  onTryExtra,
  extraAllowed,
}: {
  turn: ChatTurn;
  styles: ReturnType<typeof makeStyles>;
  onOpen: (noteId: string) => void;
  onTryExtra: () => void;
  extraAllowed: boolean;
}) {
  const { t } = useT();
  if (turn.failed || !turn.reply) {
    return (
      <View style={styles.botBubble}>
        <Text style={styles.meta}>{turn.text}</Text>
      </View>
    );
  }
  const reply: ChatReply = turn.reply;
  return (
    <View style={styles.botBubble}>
      {reply.refused && <Text style={styles.botText}>{t("chatRefused")}</Text>}
      {!reply.refused && !reply.found && (
        <>
          <Text style={styles.botText}>{t("chatNotFound")}</Text>
          {!extraAllowed && reply.extra === "" && (
            <Pressable onPress={onTryExtra} accessibilityRole="button">
              <Text style={styles.link}>{t("chatTryExtra")}</Text>
            </Pressable>
          )}
        </>
      )}
      {reply.found &&
        reply.points.map((pt, i) => (
          <View key={i} style={styles.point}>
            <Text selectable style={styles.botText}>
              {pt.text} <Text style={styles.cite}>{citation(pt)}</Text>
            </Text>
            <Text selectable style={styles.quote}>
              {t("chatInNote")}: “{pt.quote}”
            </Text>
            {/* nothing is made by itself: the quote opens quick add, to be read and confirmed */}
            <Pressable
              onPress={() => router.push({ pathname: "/quick-add", params: { text: pt.quote } })}
              accessibilityRole="button"
            >
              <Text style={styles.link}>{t("chatAddTask")}</Text>
            </Pressable>
          </View>
        ))}
      {reply.found && reply.sources.length > 0 && (
        <View style={styles.sources}>
          <Text style={styles.metaSmall}>{t("chatSources")}</Text>
          {reply.sources.map((s) => (
            <Pressable
              key={s.n}
              onPress={() => onOpen(s.note_id)}
              accessibilityRole="link"
              accessibilityLabel={`${t("chatOpenNote")}: ${s.title}`}
            >
              <Text style={styles.link}>
                [{s.n}] {s.title || t("untitled")}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {!reply.refused && reply.extra !== "" && (
        <View style={styles.extra}>
          <Text style={styles.extraLabel}>{t("chatExtraLabel")}</Text>
          <Text selectable style={styles.botText}>
            {reply.extra}
          </Text>
          <Text style={styles.metaSmall}>{t("chatExtraHint")}</Text>
        </View>
      )}
    </View>
  );
}

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    flex: { flex: 1 },
    screen: { padding: 16, gap: 12, flexGrow: 1 },
    meta: { fontSize: 13, color: p.textMuted },
    metaSmall: { fontSize: 12, color: p.textMuted },
    empty: { gap: 10, marginTop: 24, alignItems: "stretch" },
    emptyText: { color: p.textMuted, textAlign: "center", marginBottom: 6 },
    example: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: p.hairline,
      borderRadius: 18,
      paddingHorizontal: 16,
      paddingVertical: 14,
      backgroundColor: p.surface,
    },
    exampleText: { flex: 1, color: p.text, fontSize: 15 },
    userBubble: {
      alignSelf: "flex-end",
      maxWidth: "85%",
      backgroundColor: p.accent,
      borderRadius: 18,
      borderBottomRightRadius: 6,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    userText: { color: p.onAccent, fontSize: 15, lineHeight: 21 },
    botBubble: {
      alignSelf: "flex-start",
      maxWidth: "94%",
      backgroundColor: p.surface,
      borderWidth: 1,
      borderColor: p.hairline,
      borderRadius: 18,
      borderBottomLeftRadius: 6,
      paddingHorizontal: 14,
      paddingVertical: 12,
      gap: 10,
    },
    botText: { color: p.text, fontSize: 15, lineHeight: 22 },
    point: { gap: 3 },
    cite: { color: p.violetText, fontSize: 13, fontWeight: "700" },
    quote: { color: p.textMuted, fontSize: 12.5, fontStyle: "italic", lineHeight: 18 },
    sources: {
      gap: 2,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: p.hairline,
      paddingTop: 8,
    },
    link: { color: p.violetText, paddingVertical: 3, fontSize: 14 },
    extra: {
      gap: 4,
      borderRadius: 12,
      borderWidth: 1,
      borderStyle: "dashed",
      borderColor: p.warn,
      padding: 10,
      backgroundColor: p.fill,
    },
    extraLabel: { color: p.warn, fontWeight: "700", fontSize: 12.5 },
    bar: {
      gap: 8,
      padding: 12,
      backgroundColor: p.bg,
    },
    extraRow: { flexDirection: "row", alignItems: "center", gap: 10 },
    extraTitle: { fontSize: 13.5, fontWeight: "600", color: p.text },
    inputRow: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
    input: {
      flex: 1,
      backgroundColor: p.fill,
      borderRadius: 24,
      paddingHorizontal: 18,
      paddingVertical: 12,
      maxHeight: 110,
      color: p.text,
    },
    send: {
      width: 48,
      height: 48,
      borderRadius: 24,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: p.accent,
    },
    sendOff: { opacity: 0.45 },
    sendText: { color: p.onAccent, fontWeight: "700" },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
