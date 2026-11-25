/**
 * Connected apps: the AI agents the person has allowed to read or change their notes and tasks,
 * what each may do and when it last did something, with a button to end the access at once.
 */
import { router, useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { errorKey } from "../src/errors";
import type { MessageKey } from "../src/i18n";
import { useT } from "../src/store/provider";
import { useSession } from "../src/sync/provider";
import { type Connection, ConnectionsClient, SCOPE_KEYS } from "../src/sync/connections";
import { Card, Divider } from "../src/ui/kit";
import { Sheet } from "../src/ui/sheet";
import { Text } from "../src/ui/text";
import { usePalette } from "../src/ui/theme";

export default function ConnectionsSheet() {
  const p = usePalette();
  const { t, lang } = useT();
  const { api, state } = useSession();
  const client = useMemo(() => new ConnectionsClient(api), [api]);
  const [items, setItems] = useState<Connection[] | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);

  const load = useCallback(() => {
    if (state === "signed_out") return;
    client.list().then(
      (list) => {
        setItems(list);
        setError(null);
      },
      (e: unknown) => setError(errorKey(e)),
    );
  }, [client, state]);
  useFocusEffect(load);

  const when = (iso: string) =>
    new Date(iso).toLocaleString(lang === "vi" ? "vi-VN" : "en-US", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });

  const revoke = (c: Connection) =>
    Alert.alert(t("disconnectApp", { name: c.client_name }), t("disconnectHint"), [
      { text: t("cancel"), style: "cancel" },
      {
        text: t("disconnect"),
        style: "destructive",
        onPress: () => client.revoke(c.id).then(load, (e: unknown) => Alert.alert(t(errorKey(e)))),
      },
    ]);

  return (
    <Sheet onClose={() => router.back()} scroll>
      <Text style={{ fontSize: 20, fontWeight: "700", color: p.text }}>{t("connectedApps")}</Text>
      <Text style={{ fontSize: 13, color: p.textMuted, lineHeight: 19 }}>
        {t("connectedAppsHint")}
      </Text>
      {state === "signed_out" && <Text style={{ color: p.textMuted }}>{t("connectedSignIn")}</Text>}
      {error && <Text style={{ color: p.danger }}>{t(error)}</Text>}
      {items !== null && items.length === 0 && (
        <Text style={{ color: p.textMuted, textAlign: "center", marginVertical: 18 }}>
          {t("connectedNone")}
        </Text>
      )}
      {items !== null && items.length > 0 && (
        <Card>
          {items.map((c, i) => (
            <View key={c.id}>
              {i > 0 && <Divider />}
              <View style={{ padding: 14, gap: 4 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <Text style={{ flex: 1, fontSize: 16, fontWeight: "600", color: p.text }}>
                    {c.client_name}
                  </Text>
                  <Pressable
                    onPress={() => revoke(c)}
                    accessibilityRole="button"
                    accessibilityLabel={t("disconnectApp", { name: c.client_name })}
                    hitSlop={8}
                  >
                    <Text style={{ fontSize: 14, fontWeight: "600", color: p.danger }}>
                      {t("disconnect")}
                    </Text>
                  </Pressable>
                </View>
                <Text style={{ fontSize: 13, color: p.textMuted }}>
                  {c.scopes
                    .map((s) => (s in SCOPE_KEYS ? t(SCOPE_KEYS[s as keyof typeof SCOPE_KEYS]) : s))
                    .join(" · ")}
                </Text>
                <Text style={{ fontSize: 12, color: p.textFaint }}>
                  {c.last_used_at
                    ? t("lastUsed", { when: when(c.last_used_at) })
                    : t("connectedOn", { when: when(c.created_at) })}
                </Text>
              </View>
            </View>
          ))}
        </Card>
      )}
    </Sheet>
  );
}
