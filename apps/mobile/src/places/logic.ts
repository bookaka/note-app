/**
 * The decisions of reminders by location, without the phone: which places must be watched, which
 * tasks a place event is for, and how to name a region. The phone's geofencing (src/places/
 * geofence.ts) only reports "entered X" or "left X"; everything else is decided here.
 */
import type { GeoPlace, PlaceTrigger, TaskPlaceLink } from "../store/places";
import { isDoneOn, isOnDay } from "../tasks/dates";
import type { Task } from "../tasks/model";

/** Android keeps a few geofences per app (100); a person has far fewer places than that. */
export const MAX_REGIONS = 20;

/** The same task is not announced again within this long (a stop at a place edge flickers). */
export const COOLDOWN_MS = 60 * 60 * 1000;

const EARTH_M = 6_371_000;

/** Distance in metres between two points (haversine). */
export function distanceM(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A region's name carries the space so a background event finds the right set of places. */
export const regionId = (space: string, placeId: string) => `${space}:${placeId}`;

export function parseRegionId(id: string): { space: string; placeId: string } | null {
  // a space id may hold a colon; a place id (a UUID) never does
  const i = id.lastIndexOf(":");
  return i > 0 && i < id.length - 1 ? { space: id.slice(0, i), placeId: id.slice(i + 1) } : null;
}

const waiting = (t: Task, today: string) => t.parentId === null && !isDoneOn(t, today);

/**
 * The places that need watching: those a task that is not done points at. A task that is dated for
 * a later day is watched too (the app may not run on that day); it is held back when the event
 * comes, see dueTasks.
 */
export function placesToWatch(
  places: GeoPlace[],
  links: TaskPlaceLink[],
  tasks: Task[],
  today: string,
): GeoPlace[] {
  const live = new Set(
    links
      .filter((l) => tasks.some((t) => t.id === l.taskId && waiting(t, today)))
      .map((l) => l.placeId),
  );
  return places.filter((p) => live.has(p.id)).slice(0, MAX_REGIONS);
}

/** A report is a trip only if it changes the state last known (a first or repeated one is not). */
export const isTrip = (was: boolean | null, inside: boolean) => was !== null && was !== inside;

export type PlaceEvent = "enter" | "exit";

/** The tasks to remind about when the person enters or leaves a place. */
export function dueTasks(
  event: PlaceEvent,
  placeId: string,
  links: TaskPlaceLink[],
  tasks: Task[],
  today: string,
  now: number,
): Task[] {
  const want: PlaceTrigger = event === "enter" ? "arrive" : "leave";
  const out: Task[] = [];
  for (const l of links) {
    if (l.placeId !== placeId || l.trigger !== want) continue;
    const t = tasks.find((x) => x.id === l.taskId);
    if (!t || !waiting(t, today)) continue;
    // a one-off task counts from its day on; a repeating one only on the days it happens
    if (t.repeat === "none" ? t.day !== null && t.day > today : !isOnDay(t, today)) continue;
    if (now - l.firedAt < COOLDOWN_MS) continue;
    out.push(t);
  }
  return out;
}

/** The phone's maps app at the point: Android's geo: link, Apple Maps on iOS. */
export function mapLink(pl: { lat: number; lng: number; name: string }, os: string): string {
  const at = `${pl.lat},${pl.lng}`;
  const label = encodeURIComponent(pl.name);
  return os === "ios"
    ? `https://maps.apple.com/?ll=${at}&q=${label}`
    : `geo:${at}?q=${at}(${label})`;
}
