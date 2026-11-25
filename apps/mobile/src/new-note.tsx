/** Making a note from the Notes tab: in the folder or tag being shown, then opening it. */
import { router } from "expo-router";
import { Alert } from "react-native";
import { errorKey } from "./errors";
import { useStore, useT } from "./store/provider";
import { useUiState } from "./ui-state";

export function useNewNote(): () => void {
  const store = useStore();
  const { t } = useT();
  const place = useUiState((s) => s.place);
  return () => {
    try {
      const note = store.createNote({
        folderId: place.kind === "folder" ? place.id : null,
        tags: place.kind === "tag" ? [place.tag] : [],
      });
      router.push(`/note/${note.id}?new=1`);
    } catch (e) {
      Alert.alert(t(errorKey(e)));
    }
  };
}
