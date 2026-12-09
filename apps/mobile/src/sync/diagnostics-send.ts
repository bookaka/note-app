/** Sends the error report a person chose to send (Settings > Diagnostics). Never called by itself. */
import type { ApiClient } from "./api";

/** The server keeps up to 20000 characters; a longer report is cut (the newest lines are last). */
export const MAX_REPORT = 19_000;

export function clipReport(report: string): string {
  return report.length <= MAX_REPORT
    ? report
    : report.slice(0, 600) + "\n…\n" + report.slice(-(MAX_REPORT - 610));
}

export async function sendReport(
  api: ApiClient,
  o: { app: string; platform: "android" | "ios" | "web"; report: string },
): Promise<void> {
  await api.request("POST", "/v1/diagnostics", {
    body: { app: o.app.slice(0, 64), platform: o.platform, report: clipReport(o.report) },
  });
}
