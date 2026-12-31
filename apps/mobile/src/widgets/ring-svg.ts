/**
 * The ring as an SVG: a pink arc on a light track. With everything done the ring is full and has a
 * tick in it (the widget then has no number to show); with no task at all the track is dashed.
 */
export function ringSvg(
  done: number,
  total: number,
  colors: { track: string; pink: string; text: string } = {
    track: "#ebe6ef",
    pink: "#ff5c93",
    text: "#121016",
  },
): string {
  const r = 34;
  const c = 2 * Math.PI * r;
  const f = total === 0 ? 0 : Math.min(1, done / total);
  const dashed = total === 0 ? ` stroke-dasharray="7 9"` : "";
  const tick =
    f === 1
      ? `<path d="M28 43 L38 53 L57 31" fill="none" stroke="${colors.text}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`
      : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="84" height="84" viewBox="0 0 84 84">` +
    `<circle cx="42" cy="42" r="${r}" fill="none" stroke="${colors.track}" stroke-width="9"${dashed}/>` +
    (f > 0
      ? `<circle cx="42" cy="42" r="${r}" fill="none" stroke="${colors.pink}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - f)).toFixed(1)}" transform="rotate(-90 42 42)"/>`
      : "") +
    tick +
    `</svg>`
  );
}
