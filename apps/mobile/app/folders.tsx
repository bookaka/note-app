/** Folders and tags as a sheet over the Notes tab (P14). */
import { router } from "expo-router";
import { FolderList } from "../src/components/folder-sheet";
import { Sheet } from "../src/ui/sheet";
import { useUiState } from "../src/ui-state";

export default function FoldersSheet() {
  const setPlace = useUiState((s) => s.setPlace);
  return (
    <Sheet onClose={() => router.back()} scroll>
      <FolderList
        onPick={(place) => {
          setPlace(place);
          router.back();
          router.navigate("/notes");
        }}
      />
    </Sheet>
  );
}
