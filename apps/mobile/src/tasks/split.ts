/**
 * Several tasks in one breath: "gọi khách 9h rồi nộp báo cáo; mua sữa" is three tasks. Speaking
 * gives one long line, so quick add offers to add each part as its own task. The parts are cut at
 * a line break, a semicolon, or the words that mean "and then" ("rồi", "sau đó", "then"). A plain
 * "và" / "and" is not a cut: it joins things inside one task ("mua sữa và bánh") as often as it
 * separates two tasks.
 */
const CUT = /\s*(?:[;\n]+|\s(?:rồi|sau đó|sau do|and then|then)\s)\s*/giu;

export const MAX_SPLIT_TASKS = 10;

/** The parts of a line; a line with no cut gives itself (one part, or none when it is empty). */
export function splitTasks(text: string): string[] {
  const parts = text
    .split(CUT)
    .map((p) => p.trim())
    .filter((p) => [...p].length >= 2);
  return parts.slice(0, MAX_SPLIT_TASKS);
}
