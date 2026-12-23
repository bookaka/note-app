/**
 * A day on a 15-minute grid for the phone: hold a task and drag it to a time, drag a block to move
 * it, pull the grip under a block to change its length, drag a block above the grid to take its time
 * away. Overlapping blocks sit side by side; today has a line for now. The placement rules are in
 * tasks/blocks (the web calendar uses the same ones).
 */
import React, { useEffect, useRef, useState, type ReactNode } from "react";
import { PanResponder, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useStore, useT } from "../store/provider";
import {
  blockPatch,
  clearBlockPatch,
  dayPatch,
  DAY_HOURS,
  layoutBlocks,
  lengthOf,
  resizePatch,
} from "../tasks/blocks";
import { minutesOf, rangeLabel } from "../tasks/dates";
import type { Task } from "../tasks/model";
import { Text } from "./text";
import { usePalette } from "./theme";
import { useToast } from "./toast";

const HOUR_PX = 56;
const PX_PER_MIN = HOUR_PX / 60;
const LABEL_W = 48;
const INK = "#121016";

/** Holds for a moment, then follows the finger; reports where it was let go (screen y, and y inside it). */
function Draggable({
  children,
  onStart,
  onDrop,
  style,
}: {
  children: ReactNode;
  onStart: () => void;
  onDrop: (absoluteY: number, localY: number) => void;
  style?: object;
}) {
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const lifted = useSharedValue(0);
  const pan = Gesture.Pan()
    .activateAfterLongPress(250)
    .onStart(() => {
      lifted.value = 1;
      runOnJS(onStart)();
    })
    .onUpdate((e) => {
      tx.value = e.translationX;
      ty.value = e.translationY;
    })
    .onEnd((e) => {
      runOnJS(onDrop)(e.absoluteY, e.y);
    })
    .onFinalize(() => {
      lifted.value = 0;
      tx.value = withSpring(0);
      ty.value = withSpring(0);
    });
  const move = useAnimatedStyle(() => ({
    transform: [
      { translateX: tx.value },
      { translateY: ty.value },
      { scale: 1 + lifted.value * 0.04 },
    ],
    zIndex: lifted.value > 0 ? 50 : 0,
    opacity: lifted.value > 0 ? 0.92 : 1,
  }));
  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[style, move]}>{children}</Animated.View>
    </GestureDetector>
  );
}

/**
 * The handle under a block. It uses React Native's PanResponder (plain JS, no worklets) because the
 * placement rules are ordinary functions; it keeps the touch even inside a scrolling screen.
 */
function Grip({
  label,
  onStart,
  onMove,
  onEnd,
  onDone,
}: {
  label: string;
  onStart: () => void;
  onMove: (dy: number) => void;
  onEnd: (dy: number) => void;
  onDone: () => void;
}) {
  const latest = useRef({ onStart, onMove, onEnd, onDone });
  latest.current = { onStart, onMove, onEnd, onDone };
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => latest.current.onStart(),
      onPanResponderMove: (_e, g) => latest.current.onMove(g.dy),
      onPanResponderRelease: (_e, g) => {
        latest.current.onEnd(g.dy);
        latest.current.onDone();
      },
      onPanResponderTerminate: () => latest.current.onDone(),
    }),
  ).current;
  return (
    <View
      {...responder.panHandlers}
      style={styles.grip}
      accessibilityRole="adjustable"
      accessibilityLabel={label}
    >
      <View style={styles.gripBar} />
    </View>
  );
}

export function DaySchedule({
  tasks,
  day,
  isToday,
  onDragging,
}: {
  tasks: Task[];
  /** The day on screen: a task dropped on its hours moves to it. */
  day: string;
  isToday: boolean;
  /** The screen's scroll is switched off while a task is being carried. */
  onDragging: (on: boolean) => void;
}) {
  const p = usePalette();
  const store = useStore();
  const toast = useToast();
  const { t, lang } = useT();
  const [live, setLive] = useState<{ id: string; endMin: number } | null>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!isToday) return;
    const id = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(id);
  }, [isToday]);
  const gridRef = useRef<React.ComponentRef<typeof View>>(null);
  const draggable = (x: Task) => x.repeat === "none" && x.parentId === null;
  const open = tasks.filter((x) => x.doneDay === null || x.repeat !== "none");
  const loose = open.filter((x) => x.startMin === null && draggable(x));
  const timed = open.filter((x) => x.startMin !== null);
  const startH = Math.min(DAY_HOURS.from, ...timed.map((x) => Math.floor((x.startMin ?? 0) / 60)));
  const endH = Math.max(
    DAY_HOURS.to,
    ...timed.map((x) => Math.floor(((x.startMin ?? 0) + lengthOf(x) - 1) / 60)),
  );
  const hours = Array.from({ length: endH - startH + 1 }, (_, i) => startH + i);
  const endOf = (x: Task) => (live?.id === x.id ? live.endMin : (x.startMin ?? 0) + lengthOf(x));
  const layout = layoutBlocks(
    timed.map((x) => ({ id: x.id, start: x.startMin ?? 0, end: endOf(x) })),
  );

  const set = (task: Task, patch: Partial<Task>, message: string) => {
    const before = {
      day: task.day,
      startMin: task.startMin,
      endMin: task.endMin,
      remindMin: task.remindMin,
    };
    try {
      store.updateTask(task.id, patch);
    } catch {
      return;
    }
    toast({
      message,
      actionLabel: t("undo"),
      onAction: () => store.updateTask(task.id, before),
    });
  };
  /** Where a drop landed: the minute under the finger, or null above the grid. */
  const dropAt = (task: Task, absoluteY: number, localY: number) => {
    onDragging(false);
    gridRef.current?.measureInWindow((_x, gridY) => {
      if (absoluteY < gridY) {
        if (task.startMin !== null)
          set(task, clearBlockPatch, t("blockCleared", { title: task.title }));
        return;
      }
      const at = startH * 60 + (absoluteY - gridY) / PX_PER_MIN - localY / PX_PER_MIN;
      const patch = { ...blockPatch(task, at), ...dayPatch(task, day) };
      set(
        task,
        patch,
        t("blockSet", { title: task.title, time: rangeLabel({ ...task, ...patch }, lang) }),
      );
    });
  };
  const resizeMove = (x: Task, dy: number) =>
    setLive({
      id: x.id,
      endMin: resizePatch(x, (x.startMin ?? 0) + lengthOf(x) + dy / PX_PER_MIN).endMin,
    });
  const resizeEnd = (x: Task, dy: number) =>
    commitResize(x, (x.startMin ?? 0) + lengthOf(x) + dy / PX_PER_MIN);
  const resizeDone = () => {
    setLive(null);
    onDragging(false);
  };
  const commitResize = (x: Task, end: number) => {
    const patch = resizePatch(x, end);
    if (patch.endMin !== (x.startMin ?? 0) + lengthOf(x))
      set(x, patch, t("blockSet", { title: x.title, time: rangeLabel({ ...x, ...patch }, lang) }));
  };

  const nowMin = minutesOf(now);
  return (
    <View style={[styles.wrap, { backgroundColor: p.surface, borderColor: p.hairline }]}>
      <View style={styles.loose}>
        <Text style={{ fontSize: 12, fontWeight: "700", color: p.textMuted }}>
          {t("scheduleLoose")}
        </Text>
        <View style={styles.chips}>
          {loose.length === 0 ? (
            <Text style={{ fontSize: 13, color: p.textFaint }}>{t("scheduleNoLoose")}</Text>
          ) : (
            loose.map((x) => (
              <Draggable
                key={x.id}
                onStart={() => onDragging(true)}
                onDrop={(abs, local) => dropAt(x, abs, local)}
              >
                <View style={[styles.chip, { borderColor: p.accent, backgroundColor: p.surface }]}>
                  <Text style={{ fontSize: 14, fontWeight: "600" }} numberOfLines={1}>
                    {x.title}
                  </Text>
                </View>
              </Draggable>
            ))
          )}
        </View>
        {loose.length > 0 && (
          <Text style={{ fontSize: 12, color: p.textFaint }}>{t("scheduleHold")}</Text>
        )}
      </View>
      <View ref={gridRef} collapsable={false} style={{ height: hours.length * HOUR_PX }}>
        {hours.map((h, i) => (
          <View
            key={h}
            style={[
              styles.slot,
              { height: HOUR_PX, borderTopColor: p.hairline, borderTopWidth: i === 0 ? 0 : 1 },
            ]}
          >
            <Text style={{ fontSize: 12, fontWeight: "700", color: p.textMuted }}>{h}:00</Text>
          </View>
        ))}
        {isToday && nowMin >= startH * 60 && nowMin <= (endH + 1) * 60 && (
          <View
            pointerEvents="none"
            accessibilityLabel={t("scheduleNow")}
            style={[
              styles.now,
              { top: (nowMin - startH * 60) * PX_PER_MIN, backgroundColor: p.pink },
            ]}
          >
            <View style={[styles.nowDot, { backgroundColor: p.pink }]} />
          </View>
        )}
        {timed.map((x) => {
          const start = x.startMin ?? 0;
          const end = endOf(x);
          const pos = layout.get(x.id) ?? { col: 0, cols: 1 };
          const area = `${100 / pos.cols}%` as const;
          return (
            <View
              key={x.id}
              pointerEvents="box-none"
              style={{
                position: "absolute",
                top: (start - startH * 60) * PX_PER_MIN,
                height: Math.max(22, (end - start) * PX_PER_MIN - 2),
                left: LABEL_W,
                right: 0,
              }}
            >
              <View style={{ flex: 1, flexDirection: "row" }} pointerEvents="box-none">
                <View
                  style={{ width: area, marginLeft: `${(100 / pos.cols) * pos.col}%` as const }}
                >
                  <Draggable
                    style={{ flex: 1 }}
                    onStart={() => onDragging(true)}
                    onDrop={(abs, local) => dropAt(x, abs, local)}
                  >
                    <View style={[styles.block, { backgroundColor: p.pink, borderColor: INK }]}>
                      <Text
                        style={{ fontSize: 13, fontWeight: "600", color: INK }}
                        numberOfLines={1}
                      >
                        {x.title}{" "}
                        <Text style={{ fontSize: 11, color: INK }}>
                          {rangeLabel({ ...x, endMin: end }, lang)}
                        </Text>
                      </Text>
                    </View>
                  </Draggable>
                  {draggable(x) && (
                    <Grip
                      label={t("scheduleResize", { title: x.title })}
                      onStart={() => onDragging(true)}
                      onMove={(dy) => resizeMove(x, dy)}
                      onEnd={(dy) => resizeEnd(x, dy)}
                      onDone={resizeDone}
                    />
                  )}
                </View>
              </View>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderRadius: 18, borderWidth: 1, padding: 10, overflow: "visible" },
  loose: { gap: 6, paddingBottom: 12 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10, borderWidth: 2 },
  slot: { paddingTop: 4 },
  now: { position: "absolute", left: LABEL_W - 4, right: 0, height: 2, zIndex: 5 },
  nowDot: { position: "absolute", left: -4, top: -4, width: 10, height: 10, borderRadius: 5 },
  block: { flex: 1, borderRadius: 10, borderWidth: 2, paddingHorizontal: 8, paddingVertical: 3 },
  grip: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: -8,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  gripBar: { width: 28, height: 4, borderRadius: 2, backgroundColor: INK, opacity: 0.55 },
});
