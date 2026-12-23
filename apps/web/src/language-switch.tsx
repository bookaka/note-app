/** The button that switches the pages for visitors between Vietnamese and English. */
import { useStore, useStoreQuery, useT } from "../../mobile/src/store/provider";
import { Icon } from "./ui";

export function LanguageSwitch() {
  const store = useStore();
  const { lang } = useT();
  const setting = useStoreQuery((s) => s.getSetting("language"));
  void setting;
  return (
    <button
      className="btn ghost small"
      aria-label={`${lang === "vi" ? "Ngôn ngữ" : "Language"}: ${lang === "vi" ? "EN" : "VI"}`}
      onClick={() => store.setSetting("language", lang === "vi" ? "en" : "vi")}
    >
      <Icon name="globe" size={16} /> {lang === "vi" ? "EN" : "VI"}
    </button>
  );
}
