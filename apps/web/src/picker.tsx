/** A box to pick one thing from a list by name: type to narrow it, Enter takes the first one. */
import { useState } from "react";
import { useT } from "../../mobile/src/store/provider";
import { Icon, Sheet, isEnter } from "./ui";

export interface Choice {
  id: string;
  label: string;
  /** How far to set the row in, for a tree. */
  depth?: number;
}

export function PickerSheet({
  title,
  icon,
  choices,
  first,
  onPick,
  onClose,
}: {
  title: string;
  icon: string;
  /** The rows for what is typed ("" when nothing is). */
  choices: (query: string) => Choice[];
  /** A row above the others while nothing is typed (the top level of the folders). */
  first?: { label: string; onPick: () => void };
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [query, setQuery] = useState("");
  const rows = choices(query);
  const pick = (id: string) => {
    onPick(id);
    onClose();
  };
  return (
    <Sheet title={title} onClose={onClose}>
      <input
        className="field picker-search"
        type="search"
        value={query}
        placeholder={t("pickerSearch")}
        aria-label={t("pickerSearch")}
        autoFocus
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (isEnter(e) && query.trim() !== "" && rows[0]) pick(rows[0].id);
        }}
      />
      <div className="menu">
        {first && query.trim() === "" && (
          <button
            className="menu-row"
            onClick={() => {
              first.onPick();
              onClose();
            }}
          >
            {first.label}
          </button>
        )}
        {rows.map((r) => (
          <button
            key={r.id}
            className="menu-row"
            style={r.depth ? { paddingLeft: 12 + r.depth * 18 } : undefined}
            onClick={() => pick(r.id)}
          >
            <Icon name={icon} size={18} /> {r.label}
          </button>
        ))}
        {rows.length === 0 && query.trim() !== "" && (
          <div className="sub picker-none" role="status">
            {t("pickerNone")}
          </div>
        )}
      </div>
    </Sheet>
  );
}
