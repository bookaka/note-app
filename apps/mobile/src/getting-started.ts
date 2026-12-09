/**
 * The "Getting started" card on a new person's Checklist (pure: the app and the web both use it).
 * Each step is ticked by what the person has really done, so the card needs no state of its own
 * beyond "dismissed", and it goes away by itself once every step is done.
 */
import type { MessageKey } from "./i18n";
import type { Task } from "./tasks/model";

export type StepId = "task" | "tick" | "note" | "sync";

export interface Step {
  id: StepId;
  done: boolean;
  /** What the step is called, and what to do (the hint under it). */
  titleKey: MessageKey;
  hintKey: MessageKey;
}

export interface Progress {
  steps: Step[];
  doneCount: number;
  /** True while the card should be shown. */
  show: boolean;
}

export const DISMISSED = "done";

export function gettingStarted(input: {
  tasks: Pick<Task, "doneDay" | "parentId">[];
  noteCount: number;
  signedIn: boolean;
  /** The "gettingStarted" setting. */
  dismissed: string | null;
}): Progress {
  const real = input.tasks.filter((t) => t.parentId === null);
  const steps: Step[] = [
    {
      id: "task",
      done: real.length > 0,
      titleKey: "gsTaskTitle",
      hintKey: "gsTaskHint",
    },
    {
      id: "tick",
      done: real.some((t) => t.doneDay !== null),
      titleKey: "gsTickTitle",
      hintKey: "gsTickHint",
    },
    {
      id: "note",
      done: input.noteCount > 0,
      titleKey: "gsNoteTitle",
      hintKey: "gsNoteHint",
    },
    {
      id: "sync",
      done: input.signedIn,
      titleKey: "gsSyncTitle",
      hintKey: "gsSyncHint",
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return {
    steps,
    doneCount,
    show: input.dismissed !== DISMISSED && doneCount < steps.length,
  };
}
