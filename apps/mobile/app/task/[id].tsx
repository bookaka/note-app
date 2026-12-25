/**
 * A task's sheet (P14): its name, when it happens, its list and priority. An existing task saves
 * as it is edited; a new one (made from a checklist item of a note, "new") is added with the
 * button. A task made from an item shows the note and can open it.
 */
import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../../src/ui/text";
import { errorKey } from "../../src/errors";
import { ensureNotificationPermission } from "../../src/expo-reminders";
import { useStore, useStoreQuery, useT } from "../../src/store/provider";
import { noTime, type TimeValue } from "../../src/tasks/edit";
import { useClock } from "../../src/tasks/use-tasks";
import { Icon } from "../../src/ui/icon";
import { Button, Card, Chip } from "../../src/ui/kit";
import { PlaceField, type PlaceChoice } from "../../src/components/place-field";
import { Sheet } from "../../src/ui/sheet";
import { Subtasks } from "../../src/ui/subtasks";
import { TaskHistory } from "../../src/ui/task-history";
import { TimeFields } from "../../src/ui/time-fields";
import { usePalette } from "../../src/ui/theme";
import { useToast } from "../../src/ui/toast";

export default function TaskSheet() {
  const { id, noteId, key, text } = useLocalSearchParams<{
    id: string;
    noteId?: string;
    key?: string;
    text?: string;
  }>();
  const isNew = id === "new";
  const p = usePalette();
  const { t } = useT();
  const store = useStore();
  const toast = useToast();
  const { today } = useClock();
  const existing = useStoreQuery((s) => (isNew ? undefined : s.getTask(id)));
  const lists = useStoreQuery((s) => [
    ...new Set(
      s
        .listTasks()
        .map((x) => x.list)
        .filter(Boolean),
    ),
  ]);
  const linkedNote = existing?.noteId ?? noteId ?? null;
  const noteTitle = useStoreQuery((s) => (linkedNote ? s.getNote(linkedNote)?.title : undefined));

  const [title, setTitle] = useState(existing?.title ?? text ?? "");
  const [when, setWhen] = useState<TimeValue>(
    existing
      ? {
          day: existing.day,
          startMin: existing.startMin,
          endMin: existing.endMin,
          remindMin: existing.remindMin,
          repeat: existing.repeat,
        }
      : { ...noTime, day: today, startMin: null },
  );
  const [list, setList] = useState(existing?.list ?? "");
  const [priority, setPriority] = useState(existing?.priority ?? false);
  // list and place are rarely used: tucked away until the task already has one
  const [moreOpen, setMoreOpen] = useState(false);
  const [place, setPlace] = useState<PlaceChoice | null>(() => {
    const l = existing ? store.placeOfTask(existing.id) : undefined;
    return l ? { placeId: l.placeId, trigger: l.trigger } : null;
  });
  const gone = useRef(false);
  const latest = useRef({ title, when, list, priority, place });
  latest.current = { title, when, list, priority, place };

  // An existing task is saved as it is edited, and once more when the sheet closes.
  const flush = () => {
    if (isNew || gone.current || !existing) return;
    const v = latest.current;
    if (v.title.trim() === "") return;
    try {
      store.updateTask(existing.id, {
        title: v.title,
        ...v.when,
        list: v.list,
        priority: v.priority,
      });
      const had = store.placeOfTask(existing.id);
      if (had?.placeId !== v.place?.placeId || had?.trigger !== v.place?.trigger) {
        store.setTaskPlace(existing.id, v.place);
      }
    } catch {
      // an inconsistent edit stays unsaved; the sheet shows nothing wrong until it is closed
    }
  };
  useEffect(() => {
    const timer = setTimeout(flush, 500);
    return () => clearTimeout(timer);
  });
  useEffect(() => flush, []);

  const watchPermission = (min: number | null) => {
    if (min === null) return;
    void ensureNotificationPermission(t("remindersChannel")).then((ok) => {
      if (!ok) Alert.alert(t("notificationsOffTask"));
    });
  };

  const add = () => {
    try {
      const task = store.createTask({
        title,
        ...when,
        list,
        priority,
        noteId: noteId ?? null,
        itemKey: key ?? null,
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => undefined,
      );
      if (place) store.setTaskPlace(task.id, place);
      watchPermission(task.remindMin ?? (place ? 0 : null));
      router.back();
    } catch (e) {
      Alert.alert(t(errorKey(e)));
    }
  };

  const remove = () =>
    Alert.alert(t("deleteTask"), existing?.title, [
      { text: t("cancel"), style: "cancel" },
      {
        text: t("delete"),
        style: "destructive",
        onPress: () => {
          gone.current = true;
          if (existing) {
            const steps = store.subtasksOf(existing.id);
            store.deleteTask(existing.id);
            toast({
              message: t("taskDeleted"),
              actionLabel: t("undo"),
              onAction: () => {
                store.restoreTask(existing);
                for (const s of steps) store.restoreTask(s);
              },
            });
          }
          router.back();
        },
      },
    ]);

  if (!isNew && !existing) {
    return (
      <Sheet onClose={() => router.back()}>
        <Text style={{ color: p.textMuted }}>{t("somethingWentWrong")}</Text>
      </Sheet>
    );
  }

  return (
    <Sheet
      onClose={() => {
        flush();
        if (existing) {
          watchPermission(latest.current.when.remindMin ?? (latest.current.place ? 0 : null));
        }
        router.back();
      }}
      scroll
    >
      <View style={styles.titleRow}>
        <TextInput
          style={[styles.title, { color: p.text }]}
          value={title}
          onChangeText={setTitle}
          placeholder={t("taskTitlePlaceholder")}
          placeholderTextColor={p.textFaint}
          autoFocus={isNew && !text}
          multiline
          accessibilityLabel={t("taskTitlePlaceholder")}
        />
        <Pressable
          onPress={() => setPriority(!priority)}
          accessibilityRole="switch"
          accessibilityState={{ checked: priority }}
          accessibilityLabel={t("priorityLabel")}
          hitSlop={8}
          style={[styles.flag, { backgroundColor: priority ? p.accent : p.fill }]}
        >
          <Icon name="flag" size={16} color={priority ? p.onAccent : p.textMuted} />
        </Pressable>
      </View>

      <TimeFields value={when} onChange={setWhen} today={today} />

      {(() => {
        const more = moreOpen || list !== "" || place !== null;
        return (
          <>
            <Pressable
              onPress={() => setMoreOpen(!more)}
              accessibilityRole="button"
              accessibilityState={{ expanded: more }}
              style={styles.moreRow}
            >
              <Text style={{ fontSize: 14, fontWeight: "600", color: p.textMuted }}>
                {more ? t("fewerOptions") : t("moreOptions")}
              </Text>
              <Icon name={more ? "chevron-up" : "chevron-down"} size={16} color={p.textMuted} />
            </Pressable>
            {more && (
              <>
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 13, color: p.textMuted, paddingLeft: 4 }}>
                    {t("listLabel")}
                  </Text>
                  <TextInput
                    style={[styles.listInput, { color: p.text, backgroundColor: p.fill }]}
                    value={list}
                    onChangeText={setList}
                    placeholder={t("listPlaceholder")}
                    placeholderTextColor={p.textFaint}
                    accessibilityLabel={t("listLabel")}
                  />
                  {lists.length > 0 && (
                    <View style={styles.chips}>
                      {lists.map((l) => (
                        <Chip
                          key={l}
                          label={l}
                          selected={list === l}
                          onPress={() => setList(list === l ? "" : l)}
                        />
                      ))}
                    </View>
                  )}
                </View>

                {(isNew || existing?.parentId === null) && (
                  <PlaceField value={place} onChange={setPlace} />
                )}
              </>
            )}
          </>
        );
      })()}

      {!isNew && existing && <Subtasks parentId={existing.id} today={today} />}

      {!isNew && existing && existing.repeat !== "none" && (
        <TaskHistory task={existing} today={today} />
      )}

      {linkedNote !== null && noteTitle !== undefined && (
        <Card>
          <Pressable
            onPress={() => {
              router.back();
              const item = existing?.itemKey ?? key;
              router.push({
                pathname: "/note/[id]",
                params: { id: linkedNote, ...(item ? { item } : {}) },
              });
            }}
            accessibilityRole="button"
            style={styles.noteRow}
          >
            <Icon name="file-text" size={18} color={p.accent} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 12, color: p.textMuted }}>{t("fromNote")}</Text>
              <Text style={{ fontSize: 15, color: p.text }} numberOfLines={1}>
                {noteTitle || t("untitled")}
              </Text>
            </View>
            <Text style={{ fontSize: 13, fontWeight: "600", color: p.accent }}>
              {t("openNote")}
            </Text>
          </Pressable>
        </Card>
      )}

      {!isNew && existing && (
        <Button
          variant="secondary"
          icon="clock"
          label={t("focusOnTask")}
          onPress={() => {
            router.back();
            router.push({ pathname: "/focus", params: { id: existing.id } });
          }}
        />
      )}

      {isNew ? (
        <Button label={t("addTaskAction")} disabled={title.trim() === ""} onPress={add} />
      ) : (
        <Button variant="danger" label={t("deleteTask")} onPress={remove} />
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  title: { flex: 1, fontSize: 20, fontWeight: "600", paddingVertical: 4 },
  flag: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  listInput: { height: 48, borderRadius: 16, paddingHorizontal: 16, fontSize: 15 },
  moreRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: 44,
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  noteRow: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14 },
});
