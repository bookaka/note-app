/**
 * A note's tags in a list or under a title: the first few and how many more, so a note with many
 * tags takes one short line ("#aws  #s3  +4") instead of all of them.
 */
export const TAGS_SHOWN = 2;

export function tagSummary(tags: readonly string[], shown = TAGS_SHOWN): string {
  const first = tags.slice(0, shown).map((tag) => `#${tag}`);
  const more = tags.length - first.length;
  return more > 0 ? `${first.join("  ")}  +${more}` : first.join("  ");
}
