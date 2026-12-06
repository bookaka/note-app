/** The ring as an SVG (pink arc on a light track). */
export function ringSvg(done: number, total: number): string {
  const r = 34;
  const c = 2 * Math.PI * r;
  const f = total === 0 ? 0 : Math.min(1, done / total);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="84" height="84" viewBox="0 0 84 84">` +
    `<circle cx="42" cy="42" r="${r}" fill="none" stroke="#ebe6ef" stroke-width="9"/>` +
    (f > 0
      ? `<circle cx="42" cy="42" r="${r}" fill="none" stroke="#ff5c93" stroke-width="9" stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - f)).toFixed(1)}" transform="rotate(-90 42 42)"/>`
      : "") +
    `</svg>`
  );
}
