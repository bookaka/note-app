/**
 * Comments on a note (P11): the conversation next to the note, for everyone who can read it. Type
 * "@" to mention someone who has the note; they get a notice. The list refreshes every 15 s while
 * open. Comments need the network (they live on the server, like sharing).
 */
import { type Palette, usePalette } from "../../../src/ui/theme";
import { Stack, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { Text, TextInput } from "../../../src/ui/text";
import { useKeyboardCover } from "../../../src/ui/use-keyboard-cover";
import { LockGate } from "../../../src/components/lock-gate";
import { errorKey } from "../../../src/errors";
import type { MessageKey } from "../../../src/i18n";
import { useStoreQuery, useT } from "../../../src/store/provider";
import { parseServerTime } from "../../../src/sync/api";
import {
  CommentsClient,
  handleOf,
  insertMention,
  mentionCandidates,
  mentionQuery,
  mentionsIn,
  type NoteComment,
  type Person,
} from "../../../src/sync/comments";
import { useSession } from "../../../src/sync/provider";

const REFRESH_MS = 15_000;
const MAX_CHARS = 2000;

export default function CommentsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <LockGate noteId={id}>
      <Comments id={id} />
    </LockGate>
  );
}

function Comments({ id }: { id: string }) {
  const styles = useStyles();
  const { t, date, lang } = useT();
  const { api, session } = useSession();
  const client = useMemo(() => new CommentsClient(api), [api]);
  const owner = useStoreQuery((s) => (s.getNote(id)?.shared ? null : "me"));
  const self = session.userId ?? null;
  const [items, setItems] = useState<NoteComment[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState<MessageKey | null>(null);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Person[]>([]);
  const [sending, setSending] = useState(false);

  const load = useCallback(() => {
    client.list(id).then(
      (list) => {
        setItems(list);
        setError(null);
      },
      (e: unknown) => setError(errorKey(e)),
    );
  }, [client, id]);

  useEffect(() => {
    load();
    client.people(id).then(setPeople, () => setPeople([]));
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [client, id, load]);

  const query = mentionQuery(text);
  const candidates = query === null ? [] : mentionCandidates(people, query, self);

  const time = (iso: string) => {
    const ms = parseServerTime(iso);
    const clock = new Date(ms).toLocaleTimeString(lang === "vi" ? "vi-VN" : "en-GB", {
      hour: "2-digit",
      minute: "2-digit",
    });
    return `${date(ms)} ${clock}`;
  };

  const send = () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    client
      .add(id, body, mentionsIn(body, picked))
      .then(
        (c) => {
          setItems((old) => [...(old ?? []), c]);
          setText("");
          setPicked([]);
        },
        (e: unknown) => Alert.alert(t(errorKey(e))),
      )
      .finally(() => setSending(false));
  };

  const remove = (c: NoteComment) =>
    Alert.alert(t("removeCommentConfirm"), undefined, [
      { text: t("cancel"), style: "cancel" },
      {
        text: t("remove"),
        style: "destructive",
        onPress: () =>
          void client.remove(id, c.id).then(load, (e: unknown) => Alert.alert(t(errorKey(e)))),
      },
    ]);

  const { ref: box, covered } = useKeyboardCover();

  return (
    <View ref={box} style={[styles.screen, { paddingBottom: covered }]}>
      <KeyboardAvoidingView
        style={styles.screen}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={90}
      >
        <Stack.Screen options={{ title: t("comments") }} />
        {error !== null && <Text style={styles.error}>{t(error)}</Text>}
        {items === null && error === null && <ActivityIndicator style={styles.loading} />}
        <FlatList
          data={items ?? []}
          keyExtractor={(c) => c.id}
          ListEmptyComponent={
            items === null ? undefined : <Text style={styles.empty}>{t("noComments")}</Text>
          }
          renderItem={({ item }) => {
            const mine = item.author?.user_id === self;
            const canRemove = !item.removed && (mine || owner !== null);
            return (
              <Pressable
                style={styles.comment}
                onLongPress={canRemove ? () => remove(item) : undefined}
                accessibilityHint={canRemove ? t("removeCommentHint") : undefined}
              >
                <Text style={styles.meta}>
                  {item.author ? handleOf(item.author.email) : t("formerMember")} ·{" "}
                  {time(item.created_at)}
                </Text>
                {item.removed ? (
                  <Text style={styles.removed}>{t("commentRemoved")}</Text>
                ) : (
                  <Text selectable>{item.body}</Text>
                )}
              </Pressable>
            );
          }}
        />
        {candidates.length > 0 && (
          <View style={styles.mentions}>
            {candidates.map((p) => (
              <Pressable
                key={p.user_id}
                style={styles.mention}
                onPress={() => {
                  setText(insertMention(text, p));
                  setPicked((old) =>
                    old.some((o) => o.user_id === p.user_id) ? old : [...old, p],
                  );
                }}
                accessibilityRole="button"
              >
                <Text>@{handleOf(p.email)}</Text>
                <Text style={styles.meta}>{p.email}</Text>
              </Pressable>
            ))}
          </View>
        )}
        <View style={styles.box}>
          <TextInput
            style={styles.input}
            value={text}
            onChangeText={setText}
            placeholder={t("writeComment")}
            multiline
            maxLength={MAX_CHARS}
          />
          <Pressable
            style={[styles.send, (!text.trim() || sending) && styles.disabled]}
            onPress={send}
            disabled={!text.trim() || sending}
            accessibilityRole="button"
          >
            <Text style={styles.sendText}>{t("send")}</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    screen: { flex: 1 },
    loading: { marginTop: 24 },
    error: { color: p.danger, padding: 16 },
    empty: { padding: 24, opacity: 0.6, textAlign: "center" },
    comment: { paddingHorizontal: 16, paddingVertical: 10, gap: 2 },
    meta: { fontSize: 12, opacity: 0.6 },
    removed: { fontStyle: "italic", opacity: 0.6 },
    mentions: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.border },
    mention: { paddingHorizontal: 16, paddingVertical: 8 },
    box: {
      flexDirection: "row",
      alignItems: "flex-end",
      gap: 8,
      padding: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: p.border,
    },
    input: {
      flex: 1,
      maxHeight: 120,
      borderWidth: 1,
      borderColor: p.border,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    send: {
      backgroundColor: p.accent,
      borderRadius: 8,
      paddingVertical: 10,
      paddingHorizontal: 14,
    },
    sendText: { color: p.onAccent, fontWeight: "600" },
    disabled: { opacity: 0.5 },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
