/** The search field above the list (debounced), with "only here" when a folder or tag is shown. */
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../ui/text";
import { useT } from "../store/provider";
import { useUiState } from "../ui-state";

export function SearchBar() {
  const { t } = useT();
  const { place, query, setQuery, scopeOnly, setScopeOnly } = useUiState();
  const [text, setText] = useState(query);
  useEffect(() => setText(query), [query]);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text), 150);
    return () => clearTimeout(timer);
  }, [text, setQuery]);
  return (
    <View style={styles.bar}>
      <TextInput
        style={styles.input}
        value={text}
        onChangeText={setText}
        placeholder={`🔍 ${t("searchPlaceholder")}`}
        returnKeyType="search"
        clearButtonMode="while-editing"
      />
      {place.kind !== "all" && text.trim() !== "" && (
        <Pressable
          style={[styles.chip, scopeOnly && styles.chipOn]}
          onPress={() => setScopeOnly(!scopeOnly)}
          accessibilityRole="switch"
          accessibilityState={{ checked: scopeOnly }}
        >
          <Text style={scopeOnly ? styles.chipTextOn : undefined}>{t("thisPlaceOnly")}</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", padding: 8, gap: 8 },
  input: {
    flex: 1,
    backgroundColor: "rgba(127,127,127,0.12)",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#999",
  },
  chipOn: { backgroundColor: "#3b6cff", borderColor: "#3b6cff" },
  chipTextOn: { color: "white" },
});
