/** The few react-native things the shared task and sync code touches, for the browser. */
type Listener = (state: "active" | "background") => void;

export const AppState = {
  get currentState(): "active" | "background" {
    return typeof document !== "undefined" && document.hidden ? "background" : "active";
  },
  addEventListener(_type: "change", fn: Listener): { remove: () => void } {
    const on = () => fn(document.hidden ? "background" : "active");
    document.addEventListener("visibilitychange", on);
    return { remove: () => document.removeEventListener("visibilitychange", on) };
  },
};

export const Platform = { OS: "web" as const };
