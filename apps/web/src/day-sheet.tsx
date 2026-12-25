/** Asks for one day, today or later. */
import { useState } from "react";
import { useT } from "../../mobile/src/store/provider";
import { isDay } from "../../mobile/src/tasks/model";
import { Sheet } from "./ui";

export function DaySheet({
  today,
  first,
  onPick,
  onClose,
}: {
  today: string;
  /** The day shown at the start. */
  first: string;
  onPick: (day: string) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [day, setDay] = useState(first);
  const ok = isDay(day) && day >= today;
  return (
    <Sheet title={t("pickDay")} onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok) return;
          onPick(day);
          onClose();
        }}
      >
        <input
          className="field"
          type="date"
          aria-label={t("pickDay")}
          min={today}
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
        <button className="btn" disabled={!ok}>
          {t("save")}
        </button>
      </form>
    </Sheet>
  );
}
