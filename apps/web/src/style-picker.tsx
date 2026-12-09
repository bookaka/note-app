/** Pick a colour and an icon for a note or a folder. */
import { useState } from "react";
import { STYLE_COLORS, STYLE_ICONS, type Style } from "../../mobile/src/store";
import { useT } from "../../mobile/src/store/provider";
import { STYLE_HEX } from "../../mobile/src/ui/style-colors";
import { Sheet } from "./ui";

export function StylePicker({
  title,
  initial,
  onSave,
  onClose,
}: {
  title: string;
  initial: Style | undefined;
  onSave: (style: Style | null) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [color, setColor] = useState<Style["color"]>(initial?.color ?? "");
  const [icon, setIcon] = useState(initial?.icon ?? "");
  return (
    <Sheet title={title} onClose={onClose}>
      <div className="form">
        <div className="label-s">{t("styleColor")}</div>
        <div className="swatches" role="radiogroup" aria-label={t("styleColor")}>
          <button
            className={`swatch none${color === "" ? " on" : ""}`}
            role="radio"
            aria-checked={color === ""}
            aria-label={t("styleNone")}
            onClick={() => setColor("")}
          />
          {STYLE_COLORS.map((c) => (
            <button
              key={c}
              className={`swatch${color === c ? " on" : ""}`}
              role="radio"
              aria-checked={color === c}
              aria-label={c}
              style={{ background: STYLE_HEX[c] }}
              onClick={() => setColor(c)}
            />
          ))}
        </div>
        <div className="label-s">{t("styleIcon")}</div>
        <div className="swatches" role="radiogroup" aria-label={t("styleIcon")}>
          <button
            className={`emoji none${icon === "" ? " on" : ""}`}
            role="radio"
            aria-checked={icon === ""}
            aria-label={t("styleNone")}
            onClick={() => setIcon("")}
          >
            –
          </button>
          {STYLE_ICONS.map((e) => (
            <button
              key={e}
              className={`emoji${icon === e ? " on" : ""}`}
              role="radio"
              aria-checked={icon === e}
              onClick={() => setIcon(e)}
            >
              {e}
            </button>
          ))}
        </div>
        <div className="actions">
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>
            {t("cancel")}
          </button>
          <button
            className="btn"
            onClick={() => {
              onSave(color === "" && icon === "" ? null : { color, icon });
              onClose();
            }}
          >
            {t("save")}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
