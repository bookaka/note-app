import { describe, expect, it } from "vitest";
import type { GeoPlace, TaskPlaceLink } from "../store/places";
import type { Task } from "../tasks/model";
import {
  COOLDOWN_MS,
  distanceM,
  dueTasks,
  isTrip,
  mapLink,
  parseRegionId,
  placesToWatch,
  regionId,
} from "./logic";

const task = (id: string, o: Partial<Task> = {}): Task => ({
  id,
  title: id,
  day: null,
  startMin: null,
  endMin: null,
  remindMin: null,
  repeat: "none",
  list: "",
  priority: false,
  doneDay: null,
  noteId: null,
  itemKey: null,
  parentId: null,
  order: null,
  createdAt: 0,
  updatedAt: 0,
  ...o,
});
const place = (id: string): GeoPlace => ({
  id,
  name: id,
  lat: 10.77,
  lng: 106.7,
  radius: 150,
  inside: null,
  createdAt: 0,
});
const link = (taskId: string, placeId: string, trigger: "arrive" | "leave"): TaskPlaceLink => ({
  taskId,
  placeId,
  trigger,
  firedAt: 0,
});
const TODAY = "2026-12-09";

describe("distanceM", () => {
  it("is about 111 km per degree of latitude and zero for the same point", () => {
    expect(distanceM({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeGreaterThan(110_000);
    expect(distanceM({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeLessThan(112_000);
    expect(distanceM({ lat: 10, lng: 20 }, { lat: 10, lng: 20 })).toBe(0);
  });
});

describe("region ids", () => {
  it("carry the space and the place and read back", () => {
    expect(parseRegionId(regionId("guest", "p1"))).toEqual({ space: "guest", placeId: "p1" });
    expect(parseRegionId(regionId("a:b", "p1"))).toEqual({ space: "a:b", placeId: "p1" });
    expect(parseRegionId("nothing")).toBeNull();
    expect(parseRegionId(":x")).toBeNull();
  });
});

describe("placesToWatch", () => {
  it("watches only places that a task still waiting points at", () => {
    const tasks = [task("a"), task("b", { doneDay: TODAY }), task("c", { parentId: "a" })];
    const links = [
      link("a", "home", "arrive"),
      link("b", "work", "arrive"),
      link("c", "gym", "leave"),
    ];
    const watched = placesToWatch(
      [place("home"), place("work"), place("gym")],
      links,
      tasks,
      TODAY,
    );
    expect(watched.map((p) => p.id)).toEqual(["home"]);
  });
  it("a repeating task done yesterday is waiting again today", () => {
    const tasks = [task("a", { repeat: "daily", doneDay: "2026-12-08" })];
    expect(
      placesToWatch([place("home")], [link("a", "home", "arrive")], tasks, TODAY),
    ).toHaveLength(1);
  });
});

describe("isTrip", () => {
  it("ignores the first report and repeats, counts a change", () => {
    expect(isTrip(null, true)).toBe(false);
    expect(isTrip(true, true)).toBe(false);
    expect(isTrip(false, true)).toBe(true);
    expect(isTrip(true, false)).toBe(true);
  });
});

describe("dueTasks", () => {
  const links = [
    link("a", "home", "arrive"),
    link("b", "home", "leave"),
    link("c", "home", "arrive"),
  ];
  const tasks = [task("a"), task("b"), task("c", { day: "2026-12-20" })];
  const NOW = 1e12;
  it("matches the event, the place and the day", () => {
    expect(dueTasks("enter", "home", links, tasks, TODAY, NOW).map((t) => t.id)).toEqual(["a"]);
    expect(dueTasks("exit", "home", links, tasks, TODAY, NOW).map((t) => t.id)).toEqual(["b"]);
    expect(dueTasks("enter", "work", links, tasks, TODAY, NOW)).toEqual([]);
  });
  it("is quiet for a task done, and for one announced within the hour", () => {
    const done = [task("a", { doneDay: TODAY })];
    expect(dueTasks("enter", "home", [links[0]!], done, TODAY, NOW)).toEqual([]);
    const recent = { ...link("a", "home", "arrive"), firedAt: NOW - COOLDOWN_MS + 1000 };
    expect(dueTasks("enter", "home", [recent], [task("a")], TODAY, NOW)).toEqual([]);
    const old = { ...recent, firedAt: NOW - COOLDOWN_MS - 1 };
    expect(dueTasks("enter", "home", [old], [task("a")], TODAY, NOW)).toHaveLength(1);
  });
  it("a repeating task is announced only on the days it happens", () => {
    // 2026-12-09 is a Wednesday
    const mondays = task("a", { repeat: "weekly", day: "2026-11-30" });
    const wednesdays = task("a", { repeat: "weekly", day: "2026-12-02" });
    const l = [link("a", "home", "arrive")];
    expect(dueTasks("enter", "home", l, [mondays], TODAY, NOW)).toEqual([]);
    expect(dueTasks("enter", "home", l, [wednesdays], TODAY, NOW)).toHaveLength(1);
  });
});

describe("mapLink", () => {
  it("opens the phone's maps app at the point, with the name as its label", () => {
    const pl = { lat: 10.7769, lng: 106.7009, name: "Nhà mẹ & bố" };
    expect(mapLink(pl, "android")).toBe(
      "geo:10.7769,106.7009?q=10.7769,106.7009(Nh%C3%A0%20m%E1%BA%B9%20%26%20b%E1%BB%91)",
    );
    expect(mapLink(pl, "ios")).toBe(
      "https://maps.apple.com/?ll=10.7769,106.7009&q=Nh%C3%A0%20m%E1%BA%B9%20%26%20b%E1%BB%91",
    );
  });
});
