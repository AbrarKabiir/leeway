import type { Doc } from "../../core/doc.ts";
import { isDoc } from "../../core/doc.ts";

/** Offer a file to the person, by whichever route this page is allowed to use. */
export async function saveFile(filename: string, data: string): Promise<boolean> {
  if (window.claude) {
    const downloads = await window.claude.use("downloads");
    if (!downloads) return false;
    try {
      await downloads.save({ filename, data });
      return true;
    } catch {
      return false;
    }
  }
  const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}

export const backup = (docs: Doc[]) => JSON.stringify({ app: "leeway", version: 1, docs });
export function readBackup(text: string): Doc[] {
  let x: unknown;
  try {
    x = JSON.parse(text);
  } catch {
    throw new Error("That file is not a Leeway backup.");
  }
  const b = x as { app?: unknown; docs?: unknown } | null;
  if (b?.app !== "leeway" || !Array.isArray(b.docs)) throw new Error("That file is not a Leeway backup.");
  return b.docs.filter(isDoc);
}
