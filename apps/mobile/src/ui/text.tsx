/** Text and TextInput in the theme's colors, for every screen (a style still wins over the default). */
import {
  Text as RNText,
  TextInput as RNTextInput,
  type TextInputProps,
  type TextProps,
} from "react-native";
import { withFont } from "./fonts";
import { usePalette } from "./theme";

export function Text({ style, ...rest }: TextProps) {
  const p = usePalette();
  return <RNText {...rest} style={[{ color: p.text }, withFont(style)]} />;
}

export function TextInput({ style, placeholderTextColor, ...rest }: TextInputProps) {
  const p = usePalette();
  return (
    <RNTextInput
      {...rest}
      placeholderTextColor={placeholderTextColor ?? p.textFaint}
      selectionColor={p.accent}
      keyboardAppearance={p.dark ? "dark" : "light"}
      style={[{ color: p.text }, withFont(style)]}
    />
  );
}
