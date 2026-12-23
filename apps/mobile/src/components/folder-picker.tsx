/** Pick a folder from the tree (or the top level); some folders can be left out. */
import { folderChoices } from "../picker";
import { useStoreQuery, useT } from "../store/provider";
import { PickerDialog } from "./picker-dialog";

export function FolderPicker(p: {
  visible: boolean;
  title: string;
  exclude?: Set<string>;
  onPick: (folderId: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const tree = useStoreQuery((s) => s.folderTree());
  if (!p.visible) return null;
  return (
    <PickerDialog
      title={p.title}
      first={{ label: t("topLevel"), onPick: () => p.onPick(null) }}
      choices={(query) =>
        folderChoices(tree, query, p.exclude).map((f) =>
          query.trim() === ""
            ? { id: f.id, label: `📁 ${f.name}`, depth: f.depth }
            : { id: f.id, label: `📁 ${f.path}` },
        )
      }
      onPick={p.onPick}
      onClose={p.onClose}
    />
  );
}
