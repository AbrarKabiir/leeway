/** The sentences Leeway says about a plan. */
import type { Block, Plan, Reason } from "../../core/plan.ts";
import { dayOf, fmtDur, fmtWhen, type Wall } from "../../core/time.ts";
import type { World } from "../../core/types.ts";

export function why(r: Reason): string {
  switch (r.kind) {
    case "pin": return "You put this here.";
    case "now": return "Under way now.";
    case "habit": return "Fits here today.";
    case "only": return "Nothing else needs this time more.";
    case "late": return "Already past what fits, so it goes as early as possible.";
    case "forced": return r.over ? `Has to happen now, or a deadline slips. That is why it comes before ${q(r.over)}.` : "Has to happen now, or a deadline slips.";
    case "due": return `Its deadline is tighter than that of ${q(r.over)}.`;
    case "peak": return `Deep work in your best hours, ahead of ${q(r.over)}.`;
    case "priority": return `More important than ${q(r.over)}.`;
    case "flow": return `Stays with what you were doing instead of switching to ${q(r.over)}.`;
    case "light": return `Light work, so it leaves your best hours free for things like ${q(r.over)}.`;
    case "order": return `Added before ${q(r.over)}, otherwise equal.`;
  }
}
const q = (s: string) => `“${s.length > 42 ? s.slice(0, 40).trimEnd() + "…" : s}”`;

export interface Impact {
  tone: "good" | "tight" | "bad";
  text: string;
}

/** What adding something does to everything else. */
export function impact(w: World, before: Plan, after: Plan, draftId: string, kind: "task" | "event", h24: boolean): Impact {
  const today = dayOf(before.now);
  const title = (id: string) => w.tasks.find((t) => t.id === id)?.title ?? "something";
  const late = (p: Plan) => [...p.jobs].filter(([, j]) => j.lateBy != null).map(([id]) => id);
  const was = new Set(late(before));
  const newly = late(after).filter((id) => !was.has(id));
  const mine = after.jobs.get(draftId);
  const others = newly.filter((id) => id !== draftId);
  const bits: string[] = [];

  if (newly.includes(draftId)) {
    const at = mine?.finish != null ? `The earliest it can be done is ${fmtWhen(mine.finish, today, h24)}` : "There is no room for it";
    return { tone: "bad", text: `${at}, unless something else gives.` };
  }
  if (others.length) {
    const names = others.length === 1 ? q(title(others[0]!)) : `${q(title(others[0]!))} and ${others.length - 1} more`;
    return { tone: "bad", text: `This makes ${names} late.` };
  }
  const first = after.blocks.find((b) => b.taskId === draftId);
  if (kind === "task" && first) {
    const finish = mine?.finish;
    if (first.occ != null) bits.push(`Fits, first on ${fmtWhen(first.start, today, h24)}`);
    else if (finish != null) bits.push(`Fits. Done by ${fmtWhen(finish, today, h24)}`);
  } else if (kind === "task") bits.push("Added, with no room for it in the next four weeks");
  else bits.push(was.size ? "Added. Nothing new is late" : "Nothing becomes late");

  const start = new Map(before.blocks.map((b) => [b.id, b.start]));
  const moved = new Set(after.blocks.filter((b) => start.has(b.id) && start.get(b.id) !== b.start).map((b) => b.jobId)).size;
  if (moved) bits.push(`${moved} other ${moved === 1 ? "thing moves" : "things move"}`);
  const [a, b] = [before.leeway?.minutes, after.leeway?.minutes];
  if (a != null && b != null && a > 0 && b < a - 4) bits.push(`leeway drops from ${fmtDur(a)} to ${fmtDur(b)}`);
  const tight = b != null && b < 120 && (a == null || b < a);
  return { tone: tight ? "tight" : "good", text: `${bits.join(", ").replace(/^Fits\. (.*?), /, "Fits. $1, ")}.` };
}

export function partLabel(b: Block): string {
  return b.parts > 1 ? `part ${b.part} of ${b.parts}` : "";
}

/** `unsure` is how many passed blocks nobody has confirmed. The plan presumes they happened, and must say so. */
export function sign(p: Plan, w: World, h24: boolean, unsure = 0): { tone: "clear" | "good" | "tight" | "over"; lead: string; big: string; rest: string; job: string | null } {
  const l = p.leeway;
  const today = dayOf(p.now);
  const guess = unsure ? ` This assumes the ${unsure === 1 ? "block" : `${unsure} blocks`} below went as planned.` : "";
  if (!l && unsure) return { tone: "clear", lead: "Nothing else is due", big: "All clear", rest: guess.trim(), job: null };
  if (!l) return { tone: "clear", lead: "Nothing has a deadline", big: "All clear", rest: "Add something with a due date and Leeway will tell you how long you can put it off.", job: null };
  const name = q(w.tasks.find((t) => t.id === l.criticalJob)?.title ?? "One task");
  if (l.minutes < 0) {
    const n = [...p.jobs.values()].filter((j) => j.lateBy != null).length;
    return { tone: "over", lead: "You are short by", big: fmtDur(-l.minutes), rest: n > 1 ? `${n} things will be late as it stands, starting with ${name}.${guess}` : `${name} will be late as it stands.${guess}`, job: l.criticalJob };
  }
  if (l.minutes < 5) return { tone: "tight", lead: "No time to lose", big: "0m", rest: `Every working minute counts until ${name} is done.${guess}`, job: l.criticalJob };
  return {
    tone: l.minutes < 180 ? "tight" : "good", lead: "You can afford to lose", big: fmtDur(l.minutes),
    rest: `Start again by ${fmtWhen(l.until, today, h24)} and everything is still on time. ${name} is the one to watch.${guess}`, job: l.criticalJob,
  };
}

export const ago = (ms: number, now: number): string => {
  const m = Math.round((now - ms) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
export const span = (a: Wall, b: Wall) => fmtDur(b - a);
