import { beforeEach, describe, expect, it } from "vitest";
import { useUiState } from "./ui-state";

beforeEach(() => useUiState.setState(useUiState.getInitialState()));

describe("ui state", () => {
  it("starts on all notes with an empty query", () => {
    expect(useUiState.getState().place).toEqual({ kind: "all" });
    expect(useUiState.getState().query).toBe("");
  });

  it("setPlace replaces the place and clears the query", () => {
    useUiState.getState().setQuery("hop");
    useUiState.getState().setPlace({ kind: "folder", id: "f1" });
    expect(useUiState.getState().place).toEqual({ kind: "folder", id: "f1" });
    expect(useUiState.getState().query).toBe("");
  });

  it("remembers which folders are expanded in the drawer", () => {
    const s = useUiState.getState();
    s.toggleExpanded("a");
    s.toggleExpanded("b");
    s.toggleExpanded("a");
    expect([...useUiState.getState().expanded]).toEqual(["b"]);
  });
});

describe("search scope", () => {
  it("is off by default and survives a place change", () => {
    expect(useUiState.getState().scopeOnly).toBe(false);
    useUiState.getState().setScopeOnly(true);
    useUiState.getState().setPlace({ kind: "tag", tag: "x" });
    expect(useUiState.getState().scopeOnly).toBe(true);
  });
});
