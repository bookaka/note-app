/** What the screens share: the place being shown, the search text, the open folders in the drawer. */
import { create } from "zustand";
import type { Place } from "./store";

export interface UiState {
  place: Place;
  query: string;
  /** Search only the current folder branch or tag. */
  scopeOnly: boolean;
  /** Folder ids expanded in the drawer's tree. */
  expanded: Set<string>;
  setPlace: (place: Place) => void;
  setQuery: (query: string) => void;
  setScopeOnly: (scopeOnly: boolean) => void;
  toggleExpanded: (folderId: string) => void;
}

export const useUiState = create<UiState>()((set) => ({
  place: { kind: "all" },
  query: "",
  scopeOnly: false,
  expanded: new Set<string>(),
  setPlace: (place) => set({ place, query: "" }),
  setQuery: (query) => set({ query }),
  setScopeOnly: (scopeOnly) => set({ scopeOnly }),
  toggleExpanded: (folderId) =>
    set((s) => {
      const expanded = new Set(s.expanded);
      if (expanded.has(folderId)) expanded.delete(folderId);
      else expanded.add(folderId);
      return { expanded };
    }),
}));
