import { createContext, useContext } from "react";
import type { Parsed } from "../../core/parse.ts";
import type { Plan, PlanInput } from "../../core/plan.ts";
import type { Occurrence } from "../../core/recur.ts";
import type { Day, Wall } from "../../core/time.ts";
import type { World } from "../../core/types.ts";
import type { CloudSync, ServerSync } from "../state/remote.ts";
import type { Workspace } from "../state/workspace.ts";

export type Open =
  | { at: "task"; id: string; occ: Day | null }
  | { at: "event"; id: string; occ: Occurrence | null; fresh?: boolean }
  | { at: "imported"; title: string; calendar: string; start: Wall; end: Wall }
  | { at: "rescue"; jobId: string }
  | { at: "settings"; part?: "account" }
  | { at: "off" | "palette" | "keys" | "focus" | "begin" };

export interface App {
  ws: Workspace;
  sync: ServerSync | CloudSync | null;
  world: World;
  now: Wall;
  input: PlanInput;
  /** The plan as it stands. */
  plan: Plan;
  /** The plan on screen: with the item being typed, if there is one. */
  shown: Plan;
  draft: Parsed | null;
  hue: (tag: string | null) => number | null;
  open: (o: Open | null) => void;
  toast: (text: string, undo?: boolean, extra?: { label: string; run: () => void }) => void;
  goTo: (day: Day) => void;
}

export const AppContext = createContext<App | null>(null);
export const useApp = () => useContext(AppContext)!;
