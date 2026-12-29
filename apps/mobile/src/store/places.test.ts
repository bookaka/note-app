import { describe, expect, it } from "vitest";
import { LocalStore } from ".";
import { InvalidPlaceError, MAX_PLACES, TooManyPlacesError } from "./places";
import { openNodeDb } from "./node-db";

const device = () => new LocalStore(openNodeDb(), { now: () => Date.UTC(2026, 11, 9, 3) });
const home = { name: "  Home ", lat: 10.7769, lng: 106.7009, radius: 150 };

describe("places for reminders by location", () => {
  it("keeps a place and links a task to it, without queueing anything for sync", () => {
    const s = device();
    const p = s.addPlace(home);
    expect(p).toMatchObject({ name: "Home", radius: 150 });
    expect(s.listPlaces()).toHaveLength(1);
    const t = s.createTask({ title: "Take medicine" });
    s.setTaskPlace(t.id, { placeId: p.id, trigger: "arrive" });
    expect(s.placeOfTask(t.id)).toEqual({
      taskId: t.id,
      placeId: p.id,
      trigger: "arrive",
      firedAt: 0,
    });
    s.setTaskPlace(t.id, { placeId: p.id, trigger: "leave" });
    expect(s.placeLinks()).toEqual([{ taskId: t.id, placeId: p.id, trigger: "leave", firedAt: 0 }]);
    // only the task itself is sent to the person's other devices, never where it reminds
    expect(s.queuedItems(10).map((i) => i.kind)).toEqual(["task"]);
    s.markPlaceFired(t.id, 123);
    expect(s.placeOfTask(t.id)?.firedAt).toBe(123);
    s.setTaskPlace(t.id, null);
    expect(s.placeOfTask(t.id)).toBeUndefined();
  });

  it("refuses a place with no name, a bad point, a tiny or huge circle, and a link to nothing", () => {
    const s = device();
    for (const bad of [
      { ...home, name: "  " },
      { ...home, lat: 91 },
      { ...home, lng: -181 },
      { ...home, radius: 10 },
      { ...home, radius: 99_999 },
      { ...home, radius: 150.5 },
    ]) {
      expect(() => s.addPlace(bad)).toThrow(InvalidPlaceError);
    }
    const t = s.createTask({ title: "x" });
    expect(() => s.setTaskPlace(t.id, { placeId: "nope", trigger: "arrive" })).toThrow(
      InvalidPlaceError,
    );
  });

  it("remembers whether the phone is inside a place", () => {
    const s = device();
    const p = s.addPlace(home);
    expect(s.getPlace(p.id)?.inside).toBeNull();
    s.setPlaceInside(p.id, true);
    expect(s.getPlace(p.id)?.inside).toBe(true);
    s.setPlaceInside(p.id, false);
    expect(s.getPlace(p.id)?.inside).toBe(false);
  });

  it("renames, resizes and moves a place; a moved place forgets whether the phone was inside", () => {
    const s = device();
    const p = s.addPlace(home);
    s.setPlaceInside(p.id, true);
    expect(s.updatePlace(p.id, { name: "  Mum's " })).toMatchObject({
      name: "Mum's",
      inside: true,
    });
    expect(s.updatePlace(p.id, { radius: 500 })).toMatchObject({ radius: 500, inside: null });
    s.setPlaceInside(p.id, false);
    s.updatePlace(p.id, { lat: 21.0278, lng: 105.8342 });
    expect(s.getPlace(p.id)).toMatchObject({
      lat: 21.0278,
      lng: 105.8342,
      radius: 500,
      inside: null,
    });
    expect(() => s.updatePlace(p.id, { name: " " })).toThrow(InvalidPlaceError);
    expect(() => s.updatePlace(p.id, { radius: 10 })).toThrow(InvalidPlaceError);
    expect(() => s.updatePlace("missing", { name: "X" })).toThrow(InvalidPlaceError);
    expect(s.getPlace(p.id)?.name).toBe("Mum's");
    expect(s.queuedItems(10)).toEqual([]);
  });

  it("stops at a number of places", () => {
    const s = device();
    for (let i = 0; i < MAX_PLACES; i++) s.addPlace({ ...home, name: `P${i}` });
    expect(() => s.addPlace(home)).toThrow(TooManyPlacesError);
  });

  it("removing a place takes the links to it away; a deleted task's link is ignored", () => {
    const s = device();
    const p = s.addPlace(home);
    const a = s.createTask({ title: "a" });
    const b = s.createTask({ title: "b" });
    s.setTaskPlace(a.id, { placeId: p.id, trigger: "arrive" });
    s.setTaskPlace(b.id, { placeId: p.id, trigger: "arrive" });
    s.deleteTask(b.id);
    expect(s.placeLinks().map((l) => l.taskId)).toEqual([a.id]);
    s.deletePlace(p.id);
    expect(s.placeLinks()).toEqual([]);
    expect(s.listPlaces()).toEqual([]);
  });

  it("is wiped with the space it belongs to", () => {
    const s = device();
    s.addPlace(home);
    s.useSpace("someone-else");
    expect(s.listPlaces()).toEqual([]);
    s.useSpace("guest");
    expect(s.listPlaces()).toHaveLength(1);
  });
});
