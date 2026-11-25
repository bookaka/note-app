/**
 * Shows its children only after the phone confirms the owner, when the note is locked on this
 * device (P11). Every way into a note (list, search, widget, reminder, link) goes through it.
 */
import { type Palette, usePalette } from "../ui/theme";
import { Stack } from "expo-router";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "../ui/text";
import { confirmOwner } from "../biometrics";
import { useStoreQuery, useT } from "../store/provider";

export function LockGate({ noteId, children }: { noteId: string; children: ReactNode }) {
  const styles = useStyles();
  const { t } = useT();
  const locked = useStoreQuery((s) => s.notePrefs(noteId).locked);
  const [open, setOpen] = useState(false);
  const ask = useCallback(() => {
    void confirmOwner(t("unlockNote"), t("cancel")).then(setOpen, () => setOpen(false));
  }, [t]);
  useEffect(() => {
    if (locked && !open) ask();
  }, [locked]); // asked once on arrival; the button asks again

  if (!locked || open) return <>{children}</>;
  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: "🔒" }} />
      <Text style={styles.icon}>🔒</Text>
      <Text style={styles.text}>{t("noteLocked")}</Text>
      <Pressable style={styles.button} onPress={ask} accessibilityRole="button">
        <Text style={styles.buttonText}>{t("unlockNote")}</Text>
      </Pressable>
    </View>
  );
}

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    screen: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12 },
    icon: { fontSize: 48 },
    text: { opacity: 0.7, textAlign: "center" },
    button: {
      backgroundColor: p.accent,
      borderRadius: 8,
      paddingVertical: 12,
      paddingHorizontal: 20,
    },
    buttonText: { color: p.onAccent, fontWeight: "600" },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
