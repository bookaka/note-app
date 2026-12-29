/**
 * Places for reminders by location ("remind me when I get home"). They stay on this device: their
 * coordinates are never sent to the server and are not part of what syncs, so another phone has to
 * be told where home is. A task points at one place with a trigger (on arriving or on leaving);
 * that link is also only on this device. Nothing here reads the phone's location (see
 * src/places/geofence.ts); it only keeps what the person set.
 */
import type { StoreContext } from "./context";
import { cleanTitle } from "./text";

export type PlaceTrigger = "arrive" | "leave";

export interface GeoPlace {
  id: string;
  name: string;
  lat: number;
  lng: number;
  /** Radius of the circle, in metres. */
  radius: number;
  /** Whether the phone was last known to be inside (null = not known yet). */
  inside: boolean | null;
  createdAt: number;
}

export const MIN_RADIUS = 75;
export const MAX_RADIUS = 2000;
export const MAX_PLACES = 20;

export class InvalidPlaceError extends Error {
  constructor() {
    super("place: invalid");
    this.name = "InvalidPlaceError";
  }
}

export class TooManyPlacesError extends Error {
  constructor() {
    super("place: too many");
    this.name = "TooManyPlacesError";
  }
}

interface Row {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radius_m: number;
  inside: number | null;
  created_at: number;
}

const toPlace = (r: Row): GeoPlace => ({
  id: r.id,
  name: r.name,
  lat: r.lat,
  lng: r.lng,
  radius: r.radius_m,
  inside: r.inside === null ? null : r.inside === 1,
  createdAt: r.created_at,
});

export function validPlace(p: Pick<GeoPlace, "name" | "lat" | "lng" | "radius">): boolean {
  return (
    p.name.trim() !== "" &&
    [...p.name].length <= 40 &&
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lng) &&
    p.lat >= -90 &&
    p.lat <= 90 &&
    p.lng >= -180 &&
    p.lng <= 180 &&
    Number.isInteger(p.radius) &&
    p.radius >= MIN_RADIUS &&
    p.radius <= MAX_RADIUS
  );
}

export function listPlaces(ctx: StoreContext): GeoPlace[] {
  return ctx.db
    .all<Row>("SELECT * FROM places WHERE space = ? ORDER BY created_at, id", ctx.space)
    .map(toPlace);
}

export function getPlace(ctx: StoreContext, id: string): GeoPlace | undefined {
  const r = ctx.db.get<Row>("SELECT * FROM places WHERE id = ? AND space = ?", id, ctx.space);
  return r ? toPlace(r) : undefined;
}

export function addPlace(
  ctx: StoreContext,
  input: { name: string; lat: number; lng: number; radius: number },
): GeoPlace {
  const place = { ...input, name: cleanTitle(input.name).slice(0, 40).trim() };
  if (!validPlace(place)) throw new InvalidPlaceError();
  const n = ctx.db.get<{ n: number }>(
    "SELECT count(*) AS n FROM places WHERE space = ?",
    ctx.space,
  );
  if ((n?.n ?? 0) >= MAX_PLACES) throw new TooManyPlacesError();
  const p: GeoPlace = { id: ctx.newId(), ...place, inside: null, createdAt: ctx.now() };
  ctx.db.run(
    "INSERT INTO places (id, space, name, lat, lng, radius_m, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    p.id,
    ctx.space,
    p.name,
    p.lat,
    p.lng,
    p.radius,
    p.createdAt,
  );
  return p;
}

/**
 * Renames a place, changes its circle, or moves it. A moved place forgets whether the phone was
 * inside: the system reports the new circle afresh once it is registered again.
 */
export function updatePlace(
  ctx: StoreContext,
  id: string,
  patch: { name?: string; radius?: number; lat?: number; lng?: number },
): GeoPlace {
  const old = getPlace(ctx, id);
  if (!old) throw new InvalidPlaceError();
  const next: GeoPlace = {
    ...old,
    ...patch,
    name: patch.name === undefined ? old.name : cleanTitle(patch.name).slice(0, 40).trim(),
  };
  if (!validPlace(next)) throw new InvalidPlaceError();
  const moved = next.lat !== old.lat || next.lng !== old.lng || next.radius !== old.radius;
  if (moved) next.inside = null;
  ctx.db.run(
    "UPDATE places SET name = ?, lat = ?, lng = ?, radius_m = ?, inside = ? WHERE id = ? AND space = ?",
    next.name,
    next.lat,
    next.lng,
    next.radius,
    next.inside === null ? null : next.inside ? 1 : 0,
    id,
    ctx.space,
  );
  return next;
}

/** Records whether the phone is inside a place (from the system's enter and exit reports). */
export function setPlaceInside(ctx: StoreContext, id: string, inside: boolean): void {
  ctx.db.run(
    "UPDATE places SET inside = ? WHERE id = ? AND space = ?",
    inside ? 1 : 0,
    id,
    ctx.space,
  );
}

/** Removes a place and the reminders that pointed at it. */
export function deletePlace(ctx: StoreContext, id: string): void {
  ctx.db.tx(() => {
    ctx.db.run("DELETE FROM task_places WHERE place_id = ? AND space = ?", id, ctx.space);
    ctx.db.run("DELETE FROM places WHERE id = ? AND space = ?", id, ctx.space);
  });
}

/** Makes `taskId` remind at `placeId` (or stops, with null). */
export function setTaskPlace(
  ctx: StoreContext,
  taskId: string,
  link: { placeId: string; trigger: PlaceTrigger } | null,
): void {
  ctx.db.tx(() => {
    if (link === null) {
      ctx.db.run("DELETE FROM task_places WHERE task_id = ? AND space = ?", taskId, ctx.space);
      return;
    }
    if (!getPlace(ctx, link.placeId)) throw new InvalidPlaceError();
    ctx.db.run(
      `INSERT INTO task_places (task_id, space, place_id, trigger) VALUES (?, ?, ?, ?)
       ON CONFLICT (task_id) DO UPDATE SET place_id = excluded.place_id, trigger = excluded.trigger`,
      taskId,
      ctx.space,
      link.placeId,
      link.trigger,
    );
  });
}

export interface TaskPlaceLink {
  taskId: string;
  placeId: string;
  trigger: PlaceTrigger;
  /** When the person was last reminded of this task here (ms), 0 = never. */
  firedAt: number;
}

/** The place link of one task, if it has one. */
export function placeOfTask(ctx: StoreContext, taskId: string): TaskPlaceLink | undefined {
  return placeLinks(ctx).find((l) => l.taskId === taskId);
}

/** Every place link whose task still exists (a deleted task's link is ignored). */
export function placeLinks(ctx: StoreContext): TaskPlaceLink[] {
  return ctx.db
    .all<{ task_id: string; place_id: string; trigger: PlaceTrigger; fired_at: number }>(
      `SELECT l.task_id, l.place_id, l.trigger, l.fired_at FROM task_places l
       JOIN tasks t ON t.id = l.task_id AND t.space = l.space
       WHERE l.space = ?`,
      ctx.space,
    )
    .map((r) => ({
      taskId: r.task_id,
      placeId: r.place_id,
      trigger: r.trigger,
      firedAt: r.fired_at,
    }));
}

/** Notes that the person was just reminded of `taskId` at its place (so it is not repeated at once). */
export function markPlaceFired(ctx: StoreContext, taskId: string, at: number): void {
  ctx.db.run(
    "UPDATE task_places SET fired_at = ? WHERE task_id = ? AND space = ?",
    at,
    taskId,
    ctx.space,
  );
}
