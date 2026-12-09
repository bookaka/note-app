/**
 * One team: its members, and for owners the invitations, roles, rename and delete. Every member
 * can leave. The server decides who may do what; this screen only hides owner actions from
 * members and shows the server's refusal (for example "a team needs an owner") when one comes.
 */
import { type Palette, usePalette } from "../../src/ui/theme";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Alert, Pressable, ScrollView, Share, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../../src/ui/text";
import { errorKey } from "../../src/errors";
import type { MessageKey } from "../../src/i18n";
import { useT } from "../../src/store/provider";
import { ApiError, parseServerTime } from "../../src/sync/api";
import { useSession } from "../../src/sync/provider";
import { SharesClient } from "../../src/sync/shares";
import {
  TeamsClient,
  cleanTeamName,
  type Invitation,
  type Member,
  type NewInvitation,
  type TeamDetail,
} from "../../src/sync/teams";

export default function TeamScreen() {
  const styles = useStyles();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, lang } = useT();
  const { api, session } = useSession();
  const teams = useMemo(() => new TeamsClient(api), [api]);
  const shares = useMemo(() => new SharesClient(api), [api]);
  const me = session.userId;
  const [team, setTeam] = useState<TeamDetail | null>(null);
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [fresh, setFresh] = useState<NewInvitation | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const owner = team?.role === "owner";

  const load = useCallback(() => {
    teams.get(id).then(
      async (d) => {
        setTeam(d);
        setError(null);
        setInvites(d.role === "owner" ? await teams.invitations(id).catch(() => []) : []);
      },
      (e: unknown) =>
        setError(e instanceof ApiError && e.status === 404 ? "teamGone" : errorKey(e)),
    );
  }, [teams, id]);
  useFocusEffect(load);

  const act = (work: () => Promise<unknown>, after: () => void = load) =>
    void work().then(after, (e: unknown) => Alert.alert(t(errorKey(e))));

  const confirm = (
    title: string,
    label: string,
    work: () => Promise<unknown>,
    after?: () => void,
  ) =>
    Alert.alert(title, undefined, [
      { text: t("cancel"), style: "cancel" },
      { text: label, style: "destructive", onPress: () => act(work, after) },
    ]);

  const memberActions = (m: Member) => {
    const buttons: { text: string; style?: "destructive" | "cancel"; onPress?: () => void }[] = [];
    if (m.role === "member")
      buttons.push({
        text: t("makeOwner"),
        onPress: () => act(() => teams.setRole(id, m.user_id, "owner")),
      });
    else
      buttons.push({
        text: t("makeMember"),
        onPress: () => act(() => teams.setRole(id, m.user_id, "member")),
      });
    if (m.user_id !== me)
      buttons.push({
        text: t("removeFromTeam"),
        style: "destructive",
        onPress: () =>
          // First the shares that will end (both directions), then the confirmation (US10).
          void shares.preview(id, m.user_id).then(
            (ending) =>
              confirm(
                ending.length > 0
                  ? t("confirmRemoveMemberShares", { email: m.email, count: ending.length })
                  : t("confirmRemoveMember", { email: m.email }),
                t("removeFromTeam"),
                () => teams.removeMember(id, m.user_id),
              ),
            (e: unknown) => Alert.alert(t(errorKey(e))),
          ),
      });
    buttons.push({ text: t("cancel"), style: "cancel" });
    Alert.alert(m.email, undefined, buttons);
  };

  const share = (inv: NewInvitation) =>
    void Share.share({
      message: t("inviteShareText", { team: team?.name ?? "", code: inv.code }),
    });

  if (team === null) {
    return (
      <View style={styles.center}>
        <Stack.Screen options={{ title: t("teams") }} />
        {error !== null && <Text style={styles.error}>{t(error)}</Text>}
      </View>
    );
  }

  const day = (iso: string) =>
    new Date(parseServerTime(iso)).toLocaleDateString(lang === "vi" ? "vi-VN" : "en-GB");

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Stack.Screen options={{ title: team.name }} />
      {error !== null && <Text style={styles.error}>{t(error)}</Text>}

      {owner && renaming !== null && (
        <View style={styles.inline}>
          <TextInput
            style={[styles.input, styles.grow]}
            value={renaming}
            onChangeText={setRenaming}
            maxLength={100}
            autoFocus
          />
          <Pressable
            style={styles.button}
            onPress={() => {
              const clean = cleanTeamName(renaming);
              if (!clean) return Alert.alert(t("teamNameInvalid"));
              act(
                () => teams.rename(id, clean),
                () => {
                  setRenaming(null);
                  load();
                },
              );
            }}
          >
            <Text style={styles.buttonText}>{t("save")}</Text>
          </Pressable>
        </View>
      )}

      <Text style={styles.header}>{t("members")}</Text>
      {team.members.map((m) => (
        <Pressable
          key={m.user_id}
          style={styles.row}
          disabled={!owner}
          onPress={() => memberActions(m)}
          accessibilityRole={owner ? "button" : "text"}
        >
          <Text>{m.user_id === me ? t("youSuffix", { email: m.email }) : m.email}</Text>
          <Text style={styles.meta}>{t(m.role === "owner" ? "roleOwner" : "roleMember")}</Text>
        </Pressable>
      ))}

      {owner && (
        <>
          <Text style={styles.header}>{t("invitations")}</Text>
          {fresh !== null && (
            <View style={styles.fresh}>
              <Text>{t("invitationCreated")}</Text>
              <Text selectable style={styles.code}>
                {fresh.code}
              </Text>
              <Pressable style={styles.button} onPress={() => share(fresh)}>
                <Text style={styles.buttonText}>{t("shareCode")}</Text>
              </Pressable>
            </View>
          )}
          {invites.length === 0 && <Text style={styles.meta}>{t("noInvitations")}</Text>}
          {invites.map((inv) => (
            <View key={inv.id} style={[styles.row, styles.inline]}>
              <Text style={styles.grow}>{t("expiresOn", { date: day(inv.expires_at) })}</Text>
              <Pressable
                onPress={() =>
                  act(
                    () => teams.revokeInvitation(id, inv.id),
                    () => {
                      if (fresh?.invitation.id === inv.id) setFresh(null);
                      load();
                    },
                  )
                }
              >
                <Text style={styles.danger}>{t("revoke")}</Text>
              </Pressable>
            </View>
          ))}
          <Pressable
            style={styles.button}
            onPress={() => act(() => teams.invite(id).then(setFresh), load)}
          >
            <Text style={styles.buttonText}>{t("inviteSomeone")}</Text>
          </Pressable>
          <Pressable style={styles.row} onPress={() => setRenaming(team.name)}>
            <Text>{t("renameTeam")}</Text>
          </Pressable>
        </>
      )}

      <Pressable
        style={styles.row}
        onPress={() =>
          void shares.preview(id, me ?? "").then(
            (ending) =>
              confirm(
                ending.length > 0
                  ? t("confirmLeaveTeamShares", { team: team.name, count: ending.length })
                  : t("confirmLeaveTeam", { team: team.name }),
                t("leaveTeam"),
                () => teams.removeMember(id, me ?? ""),
                () => router.back(),
              ),
            (e: unknown) => Alert.alert(t(errorKey(e))),
          )
        }
      >
        <Text style={styles.danger}>{t("leaveTeam")}</Text>
      </Pressable>
      {owner && (
        <Pressable
          style={styles.row}
          onPress={() =>
            confirm(
              t("confirmDeleteTeam", { team: team.name }),
              t("deleteTeam"),
              () => teams.remove(id),
              () => router.back(),
            )
          }
        >
          <Text style={styles.danger}>{t("deleteTeam")}</Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    screen: { padding: 16, gap: 8 },
    center: { flex: 1, padding: 24, justifyContent: "center" },
    header: { fontSize: 12, fontWeight: "600", opacity: 0.6, marginTop: 16 },
    row: { paddingVertical: 10 },
    inline: { flexDirection: "row", alignItems: "center", gap: 8 },
    grow: { flex: 1 },
    meta: { fontSize: 12, opacity: 0.6 },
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
    buttonText: { color: p.onAccent, fontWeight: "600" },
    fresh: { gap: 8, padding: 12, borderRadius: 8, backgroundColor: p.accentSoft },
    code: { fontFamily: "monospace", fontSize: 13 },
    error: { color: p.danger },
    danger: { color: p.danger },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
