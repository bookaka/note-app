/**
 * Reminders by location on the phone: the system watches the circles of the places a task points
 * at (Android's geofencing through expo-location, which keeps working with the app closed) and
 * wakes the app when the person enters or leaves one; then a notification names the task.
 *
 * Location never goes anywhere: the phone decides, the places and links stay in the local database
 * (src/store/places.ts), and the only thing shown is a notification on this phone.
 */
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { notifyNow } from "../expo-reminders";
import { GUEST_SPACE, type LocalStore } from "../store";
import { sharedStore } from "../store/open";
import { toDay } from "../tasks/dates";
import { dueTasks, isTrip, parseRegionId, placesToWatch, regionId, type PlaceEvent } from "./logic";

export const GEOFENCE_TASK = "calmnote-geofence";

/** How the notification reads, in the app's language; saved when regions are set up. */
interface Words {
  arrive: string; // "You are at {place}"
  leave: string; // "You left {place}"
}
const WORDS_KEY = "geoWords";

/** True when the person has allowed location all the time (needed to hear about places at rest). */
export async function hasBackgroundLocation(): Promise<boolean> {
  try {
    return (await Location.getBackgroundPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

export type LocationAccess = "all-the-time" | "only-while-open" | "denied";

/**
 * Asks for location (the app explains why first, in its own dialog): "while using the app" first,
 * then, because Android asks for it separately, "all the time".
 */
export async function requestLocationAccess(): Promise<LocationAccess> {
  const foreground = await Location.requestForegroundPermissionsAsync();
  if (!foreground.granted) return "denied";
  const background = await Location.requestBackgroundPermissionsAsync();
  return background.granted ? "all-the-time" : "only-while-open";
}

/** How long to wait for a fresh fix before using the last one the phone knows. */
const FIX_WAIT_MS = 15_000;

/** Where the phone is now (the person standing at the place they are saving), or null. */
export async function currentPoint(): Promise<{ lat: number; lng: number } | null> {
  try {
    if (!(await Location.getForegroundPermissionsAsync()).granted) {
      if (!(await Location.requestForegroundPermissionsAsync()).granted) return null;
    }
    // A fix can take a long time indoors (or never come): do not leave the person waiting
    const fresh = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), FIX_WAIT_MS)),
    ]);
    const pos = fresh ?? (await Location.getLastKnownPositionAsync());
    return pos ? { lat: pos.coords.latitude, lng: pos.coords.longitude } : null;
  } catch {
    return null;
  }
}

let registered = "";

/**
 * Sets up (or removes) the regions to watch so they match the tasks: call it after any change to
 * places, links or tasks. It does nothing when the regions are the same as last time.
 */
export async function syncGeofences(store: LocalStore, words: Words): Promise<void> {
  try {
    // a write wakes the store's listeners, which run this again: write only when it changed
    const saved = JSON.stringify(words);
    if (store.getSetting(WORDS_KEY) !== saved) store.setSetting(WORDS_KEY, saved);
    const watch = (await hasBackgroundLocation())
      ? placesToWatch(store.listPlaces(), store.placeLinks(), store.listTasks(), toDay(new Date()))
      : [];
    const sig = watch
      .map((p) => `${regionId(store.space, p.id)}@${p.lat},${p.lng},${p.radius}`)
      .join("|");
    console.warn(
      `DBG geofence sync perm watch=${watch.length} places=${store.listPlaces().length} links=${store.placeLinks().length} same=${sig === registered}`,
    );
    if (sig === registered) return;
    if (watch.length === 0) {
      if (await Location.hasStartedGeofencingAsync(GEOFENCE_TASK)) {
        await Location.stopGeofencingAsync(GEOFENCE_TASK);
      }
    } else {
      await Location.startGeofencingAsync(
        GEOFENCE_TASK,
        watch.map((p) => ({
          identifier: regionId(store.space, p.id),
          latitude: p.lat,
          longitude: p.lng,
          radius: p.radius,
          notifyOnEnter: true,
          notifyOnExit: true,
        })),
      );
    }
    registered = sig;
  } catch (e) {
    registered = "";
    console.warn(`geofence: ${e instanceof Error ? e.name : ""}`);
  }
}

/** What to do when the phone reports entering or leaving a region. Exported for tests. */
export async function onRegionEvent(event: PlaceEvent, identifier: string, now = Date.now()) {
  const parsed = parseRegionId(identifier);
  if (!parsed) return;
  // Without the app running the store starts in the guest space: use the event's. When the app is
  // open in another space the event is stale (the regions are set up again for that space), and the
  // screens must not be switched under the person.
  const store = sharedStore();
  if (store.space !== parsed.space) {
    if (store.space !== GUEST_SPACE) return;
    store.useSpace(parsed.space);
  }
  const place = store.getPlace(parsed.placeId);
  if (!place) return;
  // The system reports where the phone is when a region is registered; that is not a trip. Only a
  // change from the state last known counts.
  const inside = event === "enter";
  const was = place.inside;
  if (was !== inside) store.setPlaceInside(place.id, inside);
  if (!isTrip(was, inside)) return;
  let words: Words = { arrive: "{place}", leave: "{place}" };
  try {
    words = { ...words, ...(JSON.parse(store.getSetting(WORDS_KEY) ?? "{}") as Partial<Words>) };
  } catch {
    // keep the plain fallback
  }
  const due = dueTasks(
    event,
    place.id,
    store.placeLinks(),
    store.listTasks(),
    toDay(new Date(now)),
    now,
  );
  for (const task of due) {
    store.markPlaceFired(task.id, now);
    await notifyNow({
      taskId: task.id,
      title: task.title,
      body: (event === "enter" ? words.arrive : words.leave).replace("{place}", place.name),
    });
  }
}

// Registered when this file is loaded at the app's start (index.js), also when the system starts
// the app only to deliver the event.
TaskManager.defineTask<{
  eventType: Location.LocationGeofencingEventType;
  region: Location.LocationRegion;
}>(GEOFENCE_TASK, async ({ data, error }) => {
  if (error || !data?.region?.identifier) return;
  const event: PlaceEvent =
    data.eventType === Location.GeofencingEventType.Enter ? "enter" : "exit";
  try {
    await onRegionEvent(event, data.region.identifier);
  } catch (e) {
    console.warn(`geofence event: ${e instanceof Error ? e.name : ""}`);
  }
});
