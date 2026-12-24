/**
 * Share a note (owner): who has it now (with "stop sharing"), and sharing with a member of one of
 * your teams. Online only; the server checks that you and the person are both in the team.
 */
import { type Palette, usePalette } from "../../../src/ui/theme";
import { Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Alert, Pressable, ScrollView, Share, StyleSheet, View } from "react-native";
import { Text } from "../../../src/ui/text";
import { errorKey } from "../../../src/errors";
import type { MessageKey } from "../../../src/i18n";
import { useStoreQuery, useT } from "../../../src/store/provider";
import { useSession } from "../../../src/sync/provider";
import { LinksClient, linkAddress, type NoteLink } from "../../../src/sync/links";
import { SharesClient, type Share as NoteShare } from "../../../src/sync/shares";
import { TeamsClient, type Team, type TeamDetail } from "../../../src/sync/teams";

export default function ShareScreen() {
  const styles = useStyles();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useT();
  const { api, session } = useSession();
  const shares = useMemo(() => new SharesClient(api), [api]);
  const teams = useMemo(() => new TeamsClient(api), [api]);
  const links = useMemo(() => new LinksClient(api), [api]);
  const [link, setLink] = useState<NoteLink | null | undefined>(undefined);
  const note = useStoreQuery((s) => s.getNote(id));
  const [current, setCurrent] = useState<NoteShare[]>([]);
  const [teamList, setTeamList] = useState<Team[]>([]);
  const [team, setTeam] = useState<TeamDetail | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);

  const load = useCallback(() => {
    if (!note || note.version === 0) return;
    links.get(id).then(setLink, () => setLink(undefined));
    Promise.all([shares.list(id), teams.list()]).then(
      ([s, list]) => {
        setCurrent(s);
        setTeamList(list);
        setError(null);
      },
      (e: unknown) => setError(errorKey(e)),
    );
  }, [shares, teams, links, id, note]);
  useFocusEffect(load);

  if (!note) return null;
  if (note.version === 0) {
    return (
      <View style={styles.screen}>
        <Text>{t("shareNeedsSync")}</Text>
      </View>
    );
  }

  const fail = (e: unknown) => Alert.alert(t(errorKey(e)));
  const has = new Set(current.map((s) => s.recipient_id));
  const candidates = (team?.members ?? []).filter(
    (m) => m.user_id !== session.userId && !has.has(m.user_id),
  );

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Stack.Screen options={{ title: t("shareNote") }} />
      {error !== null && <Text style={styles.error}>{t(error)}</Text>}

      {link !== undefined && (
        <View style={{ gap: 8 }}>
          <Text style={styles.header}>{t("linkTitle")}</Text>
          <Text style={styles.meta}>{t("linkHint")}</Text>
          {link === null ? (
            <Pressable
              onPress={() => void links.create(id).then(setLink, fail)}
              accessibilityRole="button"
              style={styles.chip}
            >
              <Text>{t("linkCreate")}</Text>
            </Pressable>
          ) : (
            <>
              <Text selectable style={styles.meta}>
                {linkAddress(link) ?? t("linkNoAddress")}
              </Text>
              <View style={styles.chips}>
                {linkAddress(link) !== null && (
                  <Pressable
                    onPress={() => void Share.share({ message: linkAddress(link) ?? "" })}
                    accessibilityRole="button"
                    style={[styles.chip, styles.chipOn]}
                  >
                    <Text style={styles.chipOnText}>{t("linkShare")}</Text>
                  </Pressable>
                )}
                <Pressable
                  onPress={() =>
                    void links.remove(id).then(() => {
                      setLink(null);
                      Alert.alert(t("linkOffDone"));
                    }, fail)
                  }
                  accessibilityRole="button"
                  style={styles.chip}
                >
                  <Text style={styles.danger}>{t("linkOff")}</Text>
                </Pressable>
              </View>
            </>
          )}
        </View>
      )}

      <Text style={styles.header}>{t("sharedWith")}</Text>
      {current.length === 0 && <Text style={styles.meta}>{t("notSharedYet")}</Text>}
      {current.map((s) => (
        <View key={s.recipient_id} style={[styles.row, styles.inline]}>
          <View style={styles.grow}>
            <Text>{s.recipient_email}</Text>
            <Text style={styles.meta}>{t("viaTeam", { team: s.team_name })}</Text>
          </View>
          <Pressable
            onPress={() =>
              Alert.alert(t("confirmStopSharing", { email: s.recipient_email }), undefined, [
                { text: t("cancel"), style: "cancel" },
                {
                  text: t("stopSharing"),
                  style: "destructive",
                  onPress: () => void shares.remove(id, s.recipient_id).then(load, fail),
                },
              ])
            }
          >
            <Text style={styles.danger}>{t("stopSharing")}</Text>
          </Pressable>
        </View>
      ))}

      <Text style={styles.header}>{t("shareThroughTeam")}</Text>
      {teamList.length === 0 && <Text style={styles.meta}>{t("noTeams")}</Text>}
      <View style={styles.chips}>
        {teamList.map((tm) => (
          <Pressable
            key={tm.id}
            style={[styles.chip, team?.id === tm.id && styles.chipOn]}
            onPress={() => void teams.get(tm.id).then(setTeam, fail)}
            accessibilityRole="button"
            accessibilityState={{ selected: team?.id === tm.id }}
          >
            <Text style={team?.id === tm.id && styles.chipOnText}>{tm.name}</Text>
          </Pressable>
        ))}
      </View>

      {team !== null && (
        <>
          <Text style={styles.header}>{t("shareWithMember")}</Text>
          {candidates.length === 0 && <Text style={styles.meta}>{t("noOtherMembers")}</Text>}
          {candidates.map((m) => (
            <Pressable
              key={m.user_id}
              style={styles.row}
              onPress={() => void shares.add(id, m.user_id, team.id).then(load, fail)}
              accessibilityRole="button"
            >
              <Text>{m.email}</Text>
            </Pressable>
          ))}
        </>
      )}
    </ScrollView>
  );
}

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    screen: { padding: 16, gap: 8 },
    header: { fontSize: 12, fontWeight: "600", opacity: 0.6, marginTop: 16 },
    row: { paddingVertical: 10 },
    inline: { flexDirection: "row", alignItems: "center", gap: 8 },
    grow: { flex: 1 },
    meta: { fontSize: 12, opacity: 0.6 },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    chip: {
      borderWidth: 1,
      borderColor: p.border,
      borderRadius: 16,
      paddingHorizontal: 12,
      paddingVertical: 6,
    },
    chipOn: { borderColor: p.accent, backgroundColor: p.accent },
    chipOnText: { color: p.onAccent },
    error: { color: p.danger },
    danger: { color: p.danger },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
