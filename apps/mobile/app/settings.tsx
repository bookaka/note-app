/**
 * Account and settings as a sheet (P14), opened from the avatar on the Checklist: the account,
 * the language and the theme, the default reminder, and the ways to the rest (teams, AI, notices,
 * trash).
 */
import Constants from "expo-constants";
import { router, type Href } from "expo-router";
import { Alert, Platform, Pressable, Share, View } from "react-native";
import { Text } from "../src/ui/text";
import { AccountSection } from "../src/components/account-section";
import { SyncStatusLine } from "../src/components/sync-status";
import { SyncWarningsSection } from "../src/components/sync-warnings";
import { createLargeTestNote } from "../src/dev-tools";
import { sendReport } from "../src/sync/diagnostics-send";
import { readLog, reportFor } from "../src/diagnostics";
import { ensureNotificationPermission } from "../src/expo-reminders";
import { phonePushAvailable, unregisterPhone } from "../src/phone-push";
import type { LanguageSetting, ThemeSetting } from "../src/store";
import { useStore, useStoreQuery, useT } from "../src/store/provider";
import { useNotices, useSession, useSyncStatus } from "../src/sync/provider";
import { timeLabel } from "../src/tasks/dates";
import { defaultRemind } from "../src/tasks/edit";
import { reviewTime } from "../src/tasks/reminders";
import { Icon, type IconName } from "../src/ui/icon";
import { Card, Divider, SectionLabel, Segmented } from "../src/ui/kit";
import { usePickWhen } from "../src/ui/pick-when";
import { Sheet } from "../src/ui/sheet";
import { remindText } from "../src/tasks/badges";
import { usePalette, useThemeSetting } from "../src/ui/theme";

const REMIND_CYCLE: (number | null)[] = [15, 0, 5, 60, 1440, null];

export default function SettingsSheet() {
  const { t, lang } = useT();
  const p = usePalette();
  const store = useStore();
  const { state, email, api } = useSession();
  const notices = useNotices();
  const language = (useStoreQuery((s) => s.getSetting("language")) ?? "system") as LanguageSetting;
  const theme: ThemeSetting = useThemeSetting();
  const remind = defaultRemind(useStoreQuery((s) => s.getSetting("defaultRemind")));
  const reviewOn = useStoreQuery((s) => s.getSetting("reviewReminder")) !== "off";
  const reviewAt = reviewTime(useStoreQuery((s) => s.getSetting("reviewAt")));
  const when = usePickWhen();
  const planOn = useStoreQuery((s) => s.getSetting("planAuto")) !== "off";

  const go = (href: Href) => {
    router.back();
    router.push(href);
  };
  const summaryOn = useStoreQuery((s) => s.getSetting("morningSummary")) !== "off";
  const pushOn = useStoreQuery((s) => s.getSetting("phonePush")) !== "off";
  const togglePush = () => {
    store.setSetting("phonePush", pushOn ? "off" : "on"); // turned on: usePhonePush registers
    if (pushOn) void unregisterPhone(api);
    else {
      void ensureNotificationPermission(t("remindersChannel")).then((ok) => {
        if (!ok) Alert.alert(t("notificationsOffPush"));
      });
    }
  };
  const nextRemind = () => {
    const next = REMIND_CYCLE[(REMIND_CYCLE.indexOf(remind) + 1) % REMIND_CYCLE.length] ?? null;
    store.setSetting("defaultRemind", next === null ? "none" : String(next));
  };

  const errorCount = useStoreQuery((s) => readLog(s).length);
  const syncStatus = useSyncStatus();
  const link = (icon: IconName, label: string, onPress: () => void, detail?: string) => (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14 }}
    >
      <Icon name={icon} size={18} color={p.textMuted} />
      <Text style={{ flex: 1, fontSize: 15 }}>{label}</Text>
      {detail !== undefined && <Text style={{ fontSize: 15, color: p.textFaint }}>{detail}</Text>}
      <Icon name="chevron-right" size={16} color={p.textFaint} />
    </Pressable>
  );

  return (
    <Sheet onClose={() => router.back()} scroll>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View
          style={{
            width: 46,
            height: 46,
            borderRadius: 23,
            backgroundColor: p.accentSoft,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ fontSize: 18, fontWeight: "700", color: p.accent }}>
            {state !== "signed_out" && email ? email.charAt(0).toUpperCase() : "·"}
          </Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 16, fontWeight: "600" }} numberOfLines={1}>
            {state !== "signed_out" && email ? email : t("notSignedIn")}
          </Text>
          <SyncStatusLine />
        </View>
        <Pressable onPress={() => router.back()} accessibilityRole="button" hitSlop={8}>
          <Text style={{ fontSize: 15, fontWeight: "600", color: p.accent }}>{t("done")}</Text>
        </Pressable>
      </View>

      <View style={{ gap: 8 }}>
        <SectionLabel>{t("language")}</SectionLabel>
        <Segmented<LanguageSetting>
          label={t("language")}
          value={language}
          onChange={(v) => store.setSetting("language", v)}
          options={[
            { value: "system", label: t("languageSystem") },
            { value: "vi", label: t("languageVi") },
            { value: "en", label: t("languageEn") },
          ]}
        />
      </View>

      <View style={{ gap: 8 }}>
        <SectionLabel>{t("theme")}</SectionLabel>
        <Segmented<ThemeSetting>
          label={t("theme")}
          value={theme}
          onChange={(v) => store.setSetting("theme", v)}
          options={[
            { value: "system", label: t("languageSystem") },
            { value: "light", label: t("themeLight") },
            { value: "dark", label: t("themeDark") },
          ]}
        />
      </View>

      <SectionLabel>{t("settingsReminders")}</SectionLabel>
      <Card>
        {link(
          "bell",
          t("defaultRemind"),
          nextRemind,
          remind === null ? t("remindNone") : remindText(t, remind),
        )}
        <Divider inset={14} />
        {link(
          "sunrise",
          t("planAuto"),
          () => store.setSetting("planAuto", planOn ? "off" : "on"),
          planOn ? t("on") : t("off"),
        )}
        <Divider inset={14} />
        {link(
          "moon",
          t("reviewReminder"),
          () => store.setSetting("reviewReminder", reviewOn ? "off" : "on"),
          reviewOn ? t("on") : t("off"),
        )}
        {reviewOn && (
          <>
            <Divider inset={14} />
            {link(
              "clock",
              t("reviewAt"),
              () => when.askTime(reviewAt, (m) => store.setSetting("reviewAt", String(m))),
              timeLabel(reviewAt, lang),
            )}
          </>
        )}
        <Divider inset={14} />
        {link(
          "sun",
          t("morningSummary"),
          () => store.setSetting("morningSummary", summaryOn ? "off" : "on"),
          summaryOn ? t("on") : t("off"),
        )}
        {phonePushAvailable() && state === "signed_in" && (
          <>
            <Divider inset={14} />
            {link("smartphone", t("phonePush"), togglePush, pushOn ? t("on") : t("off"))}
            <Text style={{ fontSize: 13, color: p.textMuted, paddingHorizontal: 14 }}>
              {t("phonePushHint")}
            </Text>
            <View style={{ height: 12 }} />
          </>
        )}
      </Card>

      <SectionLabel>{t("settingsMore")}</SectionLabel>
      <Card>
        {link("link", t("connectedApps"), () => go("/connections"))}
        <Divider inset={14} />
        {link("users", t("teams"), () => go("/teams"))}
        <Divider inset={14} />
        {link("star", t("askAi"), () => go("/ask"))}
        <Divider inset={14} />
        {link(
          "inbox",
          t("notices"),
          () => go("/notices"),
          notices.items.length > 0 ? String(notices.items.length) : undefined,
        )}
        <Divider inset={14} />
        {link("map-pin", t("placesTitle"), () => go("/places"))}
        <Divider inset={14} />
        {link("download", t("importTitle"), () => go("/import"))}
        <Divider inset={14} />
        {link("trash-2", t("trash"), () => go("/trash"))}
      </Card>

      <SectionLabel>{t("settingsSupport")}</SectionLabel>
      <Card>
        {link(
          "life-buoy",
          t("diagnostics"),
          () =>
            void Share.share({
              message: reportFor(store, {
                app: Constants.expoConfig?.version ?? "0.0.0",
                platform: Platform.OS,
                language: lang,
                sync: syncStatus.kind,
              }),
            }),
          errorCount > 0 ? t("diagnosticsCount", { count: errorCount }) : t("diagnosticsNone"),
        )}
        {state === "signed_in" && (
          <>
            <Divider inset={14} />
            {link("send", t("diagnosticsSend"), () =>
              sendReport(api, {
                app: Constants.expoConfig?.version ?? "0.0.0",
                platform: Platform.OS === "ios" ? "ios" : "android",
                report: reportFor(store, {
                  app: Constants.expoConfig?.version ?? "0.0.0",
                  platform: Platform.OS,
                  language: lang,
                  sync: syncStatus.kind,
                }),
              }).then(
                () => Alert.alert(t("diagnosticsSent")),
                () => Alert.alert(t("somethingWentWrong")),
              ),
            )}
          </>
        )}
      </Card>

      <View style={{ gap: 8 }}>
        <SectionLabel>{t("account")}</SectionLabel>
        <AccountSection />
      </View>
      <SyncWarningsSection />

      <Text style={{ fontSize: 12, color: p.textFaint, textAlign: "center" }}>
        {t("about", { version: Constants.expoConfig?.version ?? "0.0.0" })}
      </Text>
      {__DEV__ && (
        <Pressable onPress={() => createLargeTestNote(store)}>
          <Text style={{ fontSize: 12, color: p.textFaint, textAlign: "center" }}>
            {`DEV · 100k · FTS ${store.fts ? "on" : "off"}`}
          </Text>
        </Pressable>
      )}
      {when.element}
    </Sheet>
  );
}
