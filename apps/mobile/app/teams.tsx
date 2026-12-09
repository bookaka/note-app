/**
 * Teams: the teams this account is in, a new team, and joining with an invitation code. Online
 * only: the list comes from the server each time the screen opens.
 */
import { type Palette, usePalette } from "../src/ui/theme";
import { randomUUID } from "expo-crypto";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../src/ui/text";
import { errorKey } from "../src/errors";
import type { MessageKey } from "../src/i18n";
import { useT } from "../src/store/provider";
import { useSession } from "../src/sync/provider";
import { Button, Card, EmptyState, Screen } from "../src/ui/kit";
import { TeamsClient, cleanTeamName, extractCode, type Team } from "../src/sync/teams";

export default function TeamsScreen() {
  const styles = useStyles();
  const { t } = useT();
  const { api, state } = useSession();
  const teams = useMemo(() => new TeamsClient(api), [api]);
  const [items, setItems] = useState<Team[] | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  // The id of a team being created is kept until it succeeds, so a retry after a lost answer is
  // the same request and never uses a second team slot.
  const [pendingId, setPendingId] = useState<string | null>(null);

  const load = useCallback(() => {
    if (state !== "signed_in") return;
    teams.list().then(
      (list) => {
        setItems(list);
        setError(null);
      },
      (e: unknown) => setError(errorKey(e)),
    );
  }, [teams, state]);
  useFocusEffect(load);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorKey(e));
    } finally {
      setBusy(false);
    }
  };

  const create = () =>
    run(async () => {
      const clean = cleanTeamName(name);
      if (!clean) {
        setError("teamNameInvalid");
        return;
      }
      const id = pendingId ?? randomUUID();
      setPendingId(id);
      const team = await teams.create(clean, id);
      setPendingId(null);
      setName("");
      load();
      router.push(`/team/${team.id}`);
    });

  const join = () =>
    run(async () => {
      const c = extractCode(code);
      if (!c) {
        setError("invalidCode");
        return;
      }
      const team = await teams.join(c);
      setCode("");
      load();
      router.push(`/team/${team.id}`);
    });

  if (state !== "signed_in") {
    return (
      <Screen>
        <EmptyState
          icon="users"
          title={t("teamsSignedOut")}
          action={<Button label={t("signIn")} onPress={() => router.push("/sign-in")} />}
        />
      </Screen>
    );
  }

  return (
    <Screen>
      <FlatList
        data={items ?? []}
        contentContainerStyle={{ paddingBottom: 24, flexGrow: 1 }}
        ItemSeparatorComponent={() => <View style={{ height: 10 }} />}
        keyExtractor={(team) => team.id}
        onRefresh={load}
        refreshing={false}
        ListHeaderComponent={
          <View style={styles.forms}>
            <View style={styles.inline}>
              <TextInput
                style={[styles.input, styles.grow]}
                value={name}
                onChangeText={(v) => {
                  setName(v);
                  setPendingId(null);
                }}
                placeholder={t("teamName")}
                maxLength={100}
              />
              <Button label={t("create")} disabled={busy} onPress={() => void create()} />
            </View>
            <View style={styles.inline}>
              <TextInput
                style={[styles.input, styles.grow]}
                value={code}
                onChangeText={setCode}
                placeholder={t("invitationCode")}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <Button
                label={t("join")}
                variant="secondary"
                disabled={busy}
                onPress={() => void join()}
              />
            </View>
            {error !== null && <Text style={styles.error}>{t(error)}</Text>}
            <Text style={styles.header}>{t("teams")}</Text>
          </View>
        }
        ListEmptyComponent={
          items === null ? undefined : <EmptyState icon="users" title={t("noTeams")} />
        }
        renderItem={({ item }) => (
          <Card style={{ marginHorizontal: 16 }}>
            <Pressable
              style={styles.row}
              onPress={() => router.push(`/team/${item.id}`)}
              accessibilityRole="button"
            >
              <Text style={styles.name}>{item.name}</Text>
              <Text style={styles.meta}>
                {t(item.role === "owner" ? "roleOwner" : "roleMember")} ·{" "}
                {t("memberCount", { count: item.member_count })}
              </Text>
            </Pressable>
          </Card>
        )}
      />
    </Screen>
  );
}

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    screen: { flex: 1, padding: 24, gap: 12 },
    forms: { padding: 16, gap: 12 },
    inline: { flexDirection: "row", gap: 8, alignItems: "center" },
    grow: { flex: 1 },
    input: {
      backgroundColor: p.fill,
      color: p.text,
      borderRadius: 16,
      height: 48,
      paddingHorizontal: 18,
    },
    button: {
      backgroundColor: p.accent,
      borderRadius: 8,
      paddingVertical: 10,
      paddingHorizontal: 16,
      alignItems: "center",
    },
    busy: { opacity: 0.6 },
    buttonText: { color: p.onAccent, fontWeight: "600" },
    error: { color: p.danger },
    header: { fontSize: 12, fontWeight: "600", opacity: 0.6, marginTop: 8 },
    empty: { padding: 24, opacity: 0.6, textAlign: "center" },
    row: { paddingHorizontal: 16, paddingVertical: 14, gap: 2 },
    name: { fontSize: 16, fontWeight: "600", color: p.text },
    meta: { fontSize: 13, color: p.textMuted },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
