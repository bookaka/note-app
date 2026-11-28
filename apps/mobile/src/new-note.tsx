/** Making a note from the Notes tab: in the folder or tag being shown, then opening it. */
import { router } from "expo-router";
import { Alert } from "react-native";
import { errorKey } from "./errors";
import { useStore, useT } from "./store/provider";
import { useUiState } from "./ui-state";

export function useNewNote(replace = false): () => void {
  const store = useStore();
  const { t } = useT();
  const place = useUiState((s) => s.place);
  return () => {
    try {
      const note = store.createNote({
        folderId: place.kind === "folder" ? place.id : null,
        tags: place.kind === "tag" ? [place.tag] : [],
      });
      const to = `/note/${note.id}?new=1` as const;
      if (replace) router.replace(to);
      else router.push(to);
    } catch (e) {
      Alert.alert(t(errorKey(e)));
    }
  };
}
