/** The quick starts offered in an empty note: a few lines of Markdown the editor turns into blocks. */
export type StarterId = "meeting" | "checklist" | "journal";

export const STARTERS: StarterId[] = ["meeting", "checklist", "journal"];

const TEXT = {
  en: {
    meeting: "## Attendees\n\n\n## Notes\n\n\n## Actions\n\n- [ ] ",
    checklist: "- [ ] \n- [ ] \n- [ ] ",
    journal: "## Today\n\n\n## What went well\n\n\n## Tomorrow\n\n- [ ] ",
  },
  vi: {
    meeting: "## Người tham dự\n\n\n## Ghi chú\n\n\n## Việc cần làm\n\n- [ ] ",
    checklist: "- [ ] \n- [ ] \n- [ ] ",
    journal: "## Hôm nay\n\n\n## Điều tốt\n\n\n## Ngày mai\n\n- [ ] ",
  },
} as const;

export function starterMarkdown(id: StarterId, lang: string): string {
  return (lang === "vi" ? TEXT.vi : TEXT.en)[id];
}
