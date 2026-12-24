/** The browser's languages in the shape expo-localization gives them. */
export function getLocales(): { languageTag: string }[] {
  const tags =
    typeof navigator !== "undefined" && navigator.languages.length > 0
      ? navigator.languages
      : ["en"];
  return tags.map((languageTag) => ({ languageTag }));
}

/** The same, for a component; a change of the browser's languages is seen when the page reloads. */
export const useLocales = getLocales;
