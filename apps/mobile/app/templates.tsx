/**
 * New note from a template (P11): the built-in templates in the app's language and the user's own
 * (saved from a note's menu), which can be removed here. The note lands where the list is.
 */
import { type Palette, usePalette } from "../src/ui/theme";
import { useMemo } from "react";
import { router, Stack } from "expo-router";
import { Alert, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "../src/ui/text";
import { errorKey } from "../src/errors";
import type { MessageKey } from "../src/i18n";
import { useStore, useStoreQuery, useT } from "../src/store/provider";
import {
  BUILTIN_TEMPLATES,
  builtinTemplateState,
  freshBody,
  type BuiltinTemplate,
} from "../src/templates";
import { useUiState } from "../src/ui-state";

const BUILTIN_NAME: Record<BuiltinTemplate, MessageKey> = {
  meeting: "templateMeeting",
  weekly: "templateWeekly",
  trip: "templateTrip",
};

export default function TemplatesScreen() {
  const styles = useStyles();
  const { t, lang } = useT();
  const store = useStore();
  const place = useUiState((s) => s.place);
  const mine = useStoreQuery((s) => s.listTemplates());

  const create = (title: string, state: Uint8Array | undefined) => {
    if (!state) return;
    try {
      const note = store.createNote({
        title,
        folderId: place.kind === "folder" ? place.id : null,
        tags: place.kind === "tag" ? [place.tag] : [],
      });
      const body = freshBody(state);
      store.appendBody(note.id, body.update, body.text);
      router.replace(`/note/${note.id}`);
    } catch (e) {
      Alert.alert(t(errorKey(e)));
    }
  };

  const remove = (id: string, name: string) =>
    Alert.alert(t("deleteTemplateConfirm", { name }), undefined, [
      { text: t("cancel"), style: "cancel" },
      { text: t("delete"), style: "destructive", onPress: () => store.deleteTemplate(id) },
    ]);

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Stack.Screen options={{ title: t("fromTemplate"), headerShown: true }} />
      <Text style={styles.section}>{t("builtinTemplates")}</Text>
      {BUILTIN_TEMPLATES.map((k) => (
        <Pressable
          key={k}
          style={styles.row}
          onPress={() => create(t(BUILTIN_NAME[k]), builtinTemplateState(k, lang))}
          accessibilityRole="button"
        >
          <Text>{t(BUILTIN_NAME[k])}</Text>
        </Pressable>
      ))}
      <Text style={styles.section}>{t("myTemplates")}</Text>
      {mine.length === 0 && <Text style={styles.hint}>{t("noTemplates")}</Text>}
      {mine.map((tpl) => (
        <View key={tpl.id} style={styles.row}>
          <Pressable
            style={styles.grow}
            onPress={() => create(tpl.name, store.templateBody(tpl.id))}
            accessibilityRole="button"
          >
            <Text>{tpl.name}</Text>
          </Pressable>
          <Pressable
            onPress={() => remove(tpl.id, tpl.name)}
            hitSlop={8}
            accessibilityRole="button"
          >
            <Text style={styles.remove}>{t("remove")}</Text>
          </Pressable>
        </View>
      ))}
    </ScrollView>
  );
}

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    screen: { padding: 16 },
    section: { marginTop: 8, marginBottom: 4, fontWeight: "600" },
    row: { flexDirection: "row", alignItems: "center", paddingVertical: 12 },
    grow: { flex: 1 },
    hint: { opacity: 0.6 },
    remove: { color: p.danger },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
