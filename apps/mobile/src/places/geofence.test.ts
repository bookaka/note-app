import { beforeEach, describe, expect, it, vi } from "vitest";
import { LocalStore } from "../store";
import { openNodeDb } from "../store/node-db";

const notify = vi.fn<(o: unknown) => Promise<undefined>>(async () => undefined);
let store: LocalStore;

vi.mock("expo-location", () => ({ GeofencingEventType: { Enter: 1, Exit: 2 }, Accuracy: {} }));
vi.mock("expo-task-manager", () => ({ defineTask: vi.fn() }));
vi.mock("../expo-reminders", () => ({ notifyNow: (o: unknown) => notify(o) }));
vi.mock("../store/open", () => ({ sharedStore: () => store }));

const { onRegionEvent } = await import("./geofence");
const { regionId } = await import("./logic");

const NOW = Date.UTC(2026, 11, 9, 5);
const HOUR = 3_600_000;

function setup() {
  store = new LocalStore(openNodeDb(), { now: () => NOW });
  const place = store.addPlace({ name: "Home", lat: 10.77, lng: 106.7, radius: 150 });
  const task = store.createTask({ title: "Take medicine" });
  store.setTaskPlace(task.id, { placeId: place.id, trigger: "arrive" });
  store.setSetting(
    "geoWords",
    JSON.stringify({ arrive: "You are at {place}", leave: "Left {place}" }),
  );
  return { place, task, id: regionId(store.space, place.id) };
}

describe("a place event", () => {
  beforeEach(() => notify.mockClear());

  it("stays quiet for the system's first report, then speaks on a real arrival", async () => {
    const { id } = setup();
    await onRegionEvent("enter", id, NOW); // the report made when the region is registered
    expect(notify).not.toHaveBeenCalled();
    await onRegionEvent("exit", id, NOW + 1);
    await onRegionEvent("enter", id, NOW + 2 * HOUR);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Take medicine", body: "You are at Home" }),
    );
  });

  it("does not repeat within the hour, and not for a task done or a trip the other way", async () => {
    const { id, task } = setup();
    await onRegionEvent("exit", id, NOW); // first report: outside
    await onRegionEvent("enter", id, NOW + 1);
    expect(notify).toHaveBeenCalledTimes(1);
    await onRegionEvent("exit", id, NOW + 2);
    await onRegionEvent("enter", id, NOW + 3); // 3 ms later: inside the hour
    expect(notify).toHaveBeenCalledTimes(1);
    await onRegionEvent("exit", id, NOW + 2 * HOUR);
    store.setTaskDone(task.id, true, "2026-12-09");
    await onRegionEvent("enter", id, NOW + 3 * HOUR);
    expect(notify).toHaveBeenCalledTimes(1); // done: no reminder
  });

  it("works for a space id that holds a colon, and never switches the open app's space", async () => {
    store = new LocalStore(openNodeDb(), { now: () => NOW });
    store.useSpace("user:abc");
    const place = store.addPlace({ name: "Work", lat: 10.8, lng: 106.7, radius: 150 });
    const task = store.createTask({ title: "Stand up" });
    store.setTaskPlace(task.id, { placeId: place.id, trigger: "arrive" });
    const id = regionId(store.space, place.id);
    await onRegionEvent("exit", id, NOW);
    await onRegionEvent("enter", id, NOW + 1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(store.space).toBe("user:abc");
    // an event for another space while the app is on a signed-in space is ignored
    await onRegionEvent("exit", regionId("other-space", "x"), NOW);
    expect(store.space).toBe("user:abc");
  });
});
