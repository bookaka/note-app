/** The keyboard shortcuts of the web version, and the sheet that lists them (press ?). */
import type { MessageKey } from "../../mobile/src/i18n";
import { useT } from "../../mobile/src/store/provider";
import { Sheet } from "./ui";

export const SHORTCUTS: { keys: string[]; label: MessageKey }[] = [
  { keys: ["Ctrl", "K"], label: "shortcutPalette" },
  { keys: ["N"], label: "shortcutNewNote" },
  { keys: ["T"], label: "shortcutNewTask" },
  { keys: ["/"], label: "shortcutSearch" },
  { keys: ["G", "C"], label: "shortcutGoChecklist" },
  { keys: ["G", "K"], label: "shortcutGoCalendar" },
  { keys: ["G", "N"], label: "shortcutGoNotes" },
  { keys: ["G", "S"], label: "shortcutGoSearch" },
  { keys: ["↑", "↓"], label: "shortcutMoveTasks" },
  { keys: ["F"], label: "shortcutFocusTask" },
  { keys: ["D"], label: "shortcutDoneTask" },
  { keys: ["T"], label: "shortcutTomorrowTask" },
  { keys: ["Delete"], label: "shortcutDeleteTask" },
  { keys: ["?"], label: "shortcutHelp" },
];

export function ShortcutsSheet({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  return (
    <Sheet title={t("webShortcuts")} onClose={onClose}>
      <dl className="shortcuts">
        {SHORTCUTS.map((s) => (
          <div key={s.label} className="shortcut">
            <dt>
              {s.keys.map((k, i) => (
                <span key={i}>
                  {i > 0 && " "}
                  <kbd>{k}</kbd>
                </span>
              ))}
            </dt>
            <dd>{t(s.label)}</dd>
          </div>
        ))}
      </dl>
    </Sheet>
  );
}
