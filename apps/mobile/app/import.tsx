/** Import from other apps on the phone: exported files become notes and tasks, read on the device. */
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { useState } from "react";
import { View } from "react-native";
import { Text } from "../src/ui/text";
import { importFiles, type ImportFile, type ImportResult } from "../src/import/run";
import { useStore, useT } from "../src/store/provider";
import { Button, Card, EmptyState, Screen } from "../src/ui/kit";
import { usePalette } from "../src/ui/theme";

const fromUri = (name: string, uri: string): ImportFile => ({
  name,
  text: () => FileSystem.readAsStringAsync(uri),
  bytes: async () => {
    const b64 = await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  },
});

export default function ImportScreen() {
  const p = usePalette();
  const { t } = useT();
  const store = useStore();
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [failed, setFailed] = useState(false);

  const pick = async () => {
    setFailed(false);
    setResult(null);
    const r = await DocumentPicker.getDocumentAsync({
      multiple: true,
      copyToCacheDirectory: true,
      type: "*/*",
    });
    if (r.canceled) return;
    setBusy({ done: 0, total: 0 });
    try {
      setResult(
        await importFiles(
          store,
          r.assets.map((a) => fromUri(a.name, a.uri)),
          (done, total) => setBusy({ done, total }),
        ),
      );
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Screen>
      <View style={{ flex: 1, padding: 16, paddingTop: 8, gap: 12, justifyContent: "center" }}>
        <EmptyState
          icon="download"
          title={t("importTitle")}
          hint={t("importHint")}
          action={
            <Button
              icon="folder"
              label={
                busy ? t("importReading", { done: busy.done, total: busy.total }) : t("importPick")
              }
              disabled={busy !== null}
              onPress={() => void pick()}
            />
          }
        />
        {(result || failed) && (
          <Card>
            <View style={{ padding: 14, gap: 6 }}>
              <Text style={{ fontSize: 15, color: failed ? p.danger : p.text }}>
                {failed
                  ? t("importFailed")
                  : t(result!.notes === 1 ? "importDoneOne" : "importDone", {
                      notes: result!.notes,
                      folders: result!.folders,
                      tasks: result!.tasks,
                    })}
              </Text>
              {result !== null && result.skipped > 0 && (
                <Text style={{ fontSize: 13, color: p.textMuted }}>
                  {result.skipped === 1
                    ? t("importSkippedOne")
                    : t("importSkipped", { count: result.skipped })}
                </Text>
              )}
            </View>
          </Card>
        )}
      </View>
    </Screen>
  );
}
