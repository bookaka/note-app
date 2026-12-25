/**
 * Asks for one day or one time with the phone's own picker. Android opens its dialog; iOS has no
 * dialog, so the picker is shown in a sheet with a Save button. Render `element` once in the screen.
 */
import DateTimePicker, { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { type ReactElement, useState } from "react";
import { Modal, Platform } from "react-native";
import { useT } from "../store/provider";
import { minutesOf, parseDay, toDay } from "../tasks/dates";
import { Button } from "./kit";
import { Sheet } from "./sheet";

interface Asked {
  mode: "date" | "time";
  value: Date;
  /** The first day that can be chosen. */
  from?: Date;
  onPick: (d: Date) => void;
}

export function usePickWhen(): {
  askDay: (day: string, onPick: (day: string) => void, from?: string) => void;
  askTime: (min: number, onPick: (min: number) => void) => void;
  element: ReactElement | null;
} {
  const { t, lang } = useT();
  const [asked, setAsked] = useState<Asked | null>(null);
  const ask = (a: Asked) => {
    if (Platform.OS !== "android") {
      setAsked(a);
      return;
    }
    DateTimePickerAndroid.open({
      value: a.value,
      mode: a.mode,
      is24Hour: lang === "vi",
      minimumDate: a.from,
      onChange: (e, d) => {
        if (e.type === "set" && d) a.onPick(d);
      },
    });
  };
  const close = () => setAsked(null);
  return {
    askDay: (day, onPick, from) =>
      ask({
        mode: "date",
        value: parseDay(day),
        from: from === undefined ? undefined : parseDay(from),
        onPick: (d) => onPick(toDay(d)),
      }),
    askTime: (min, onPick) => {
      const value = new Date();
      value.setHours(Math.floor(min / 60), min % 60, 0, 0);
      ask({ mode: "time", value, onPick: (d) => onPick(minutesOf(d)) });
    },
    element: asked && (
      <Modal transparent animationType="none" onRequestClose={close} statusBarTranslucent>
        <Sheet onClose={close} scroll>
          <DateTimePicker
            value={asked.value}
            mode={asked.mode}
            display={asked.mode === "date" ? "inline" : "spinner"}
            is24Hour={lang === "vi"}
            minimumDate={asked.from}
            onChange={(_e, d) => d && setAsked({ ...asked, value: d })}
          />
          <Button
            label={t("save")}
            onPress={() => {
              asked.onPick(asked.value);
              close();
            }}
          />
        </Sheet>
      </Modal>
    ),
  };
}
