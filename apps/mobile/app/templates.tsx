/**
 * New note from a template (P11): the built-in templates in the app's language and the user's own
 * (saved from a note's menu), which can be removed here. The note lands where the list is.
 */
import { usePalette } from "../src/ui/theme";
import { router } from "expo-router";
import { Alert, Pressable, ScrollView, View } from "react-native";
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
import { Icon } from "../src/ui/icon";
import { Card, Divider, Screen, SectionLabel } from "../src/ui/kit";

const BUILTIN_NAME: Record<BuiltinTemplate, MessageKey> = {
  meeting: "templateMeeting",
  weekly: "templateWeekly",
  trip: "templateTrip",
};

export default function TemplatesScreen() {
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

  const pal = usePalette();
  const row = (key: string, name: string, onOpen: () => void, onRemove?: () => void) => (
    <View key={key} style={{ flexDirection: "row", alignItems: "center", minHeight: 56 }}>
      <Pressable
        style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 12, padding: 14 }}
        onPress={onOpen}
        accessibilityRole="button"
      >
        <Icon name="file-text" size={20} color={pal.pinkText} />
        <Text style={{ fontSize: 16, color: pal.text }}>{name}</Text>
      </Pressable>
      {onRemove && (
        <Pressable
          onPress={onRemove}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t("remove")}
          style={{ padding: 14 }}
        >
          <Icon name="trash-2" size={18} color={pal.danger} />
        </Pressable>
      )}
    </View>
  );

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 8, gap: 8 }}>
        <SectionLabel>{t("builtinTemplates")}</SectionLabel>
        <Card>
          {BUILTIN_TEMPLATES.map((k, i) => (
            <View key={k}>
              {i > 0 && <Divider inset={46} />}
              {row(k, t(BUILTIN_NAME[k]), () =>
                create(t(BUILTIN_NAME[k]), builtinTemplateState(k, lang)),
              )}
            </View>
          ))}
        </Card>
        <View style={{ height: 8 }} />
        <SectionLabel>{t("myTemplates")}</SectionLabel>
        {mine.length === 0 ? (
          <Text
            style={{ fontSize: 14, lineHeight: 20, color: pal.textMuted, paddingHorizontal: 4 }}
          >
            {t("noTemplates")}
          </Text>
        ) : (
          <Card>
            {mine.map((tpl, i) => (
              <View key={tpl.id}>
                {i > 0 && <Divider inset={46} />}
                {row(
                  tpl.id,
                  tpl.name,
                  () => create(tpl.name, store.templateBody(tpl.id)),
                  () => remove(tpl.id, tpl.name),
                )}
              </View>
            ))}
          </Card>
        )}
      </ScrollView>
    </Screen>
  );
}
