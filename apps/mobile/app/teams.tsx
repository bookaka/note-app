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
      <View style={styles.screen}>
        <Text style={styles.empty}>{t("teamsSignedOut")}</Text>
        <Pressable style={styles.button} onPress={() => router.push("/sign-in")}>
          <Text style={styles.buttonText}>{t("signIn")}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <FlatList
      data={items ?? []}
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
            <Pressable
              style={[styles.button, busy && styles.busy]}
              disabled={busy}
              onPress={() => void create()}
              accessibilityRole="button"
            >
              <Text style={styles.buttonText}>{t("create")}</Text>
            </Pressable>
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
            <Pressable
              style={[styles.button, busy && styles.busy]}
              disabled={busy}
              onPress={() => void join()}
              accessibilityRole="button"
            >
              <Text style={styles.buttonText}>{t("join")}</Text>
            </Pressable>
          </View>
          {error !== null && <Text style={styles.error}>{t(error)}</Text>}
          <Text style={styles.header}>{t("teams")}</Text>
        </View>
      }
      ListEmptyComponent={
        items === null ? undefined : <Text style={styles.empty}>{t("noTeams")}</Text>
      }
      renderItem={({ item }) => (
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
      )}
    />
  );
}

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    screen: { flex: 1, padding: 24, gap: 12 },
    forms: { padding: 16, gap: 12 },
    inline: { flexDirection: "row", gap: 8, alignItems: "center" },
    grow: { flex: 1 },
    input: {
      borderWidth: 1,
      borderColor: p.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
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
    row: { paddingHorizontal: 16, paddingVertical: 12, gap: 2 },
    name: { fontSize: 16 },
    meta: { fontSize: 12, opacity: 0.6 },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
