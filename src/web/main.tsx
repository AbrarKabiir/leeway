import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-500.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow/latin-700.css";
import "@fontsource/barlow-condensed/latin-600.css";
import "@fontsource/barlow-condensed/latin-700.css";
import "./styles.css";
import { createRoot } from "react-dom/client";
import { sampleDocs } from "../core/sample.ts";
import { wallNow } from "../core/time.ts";
import { CloudSync, ServerSync } from "./state/remote.ts";
import { Workspace } from "./state/workspace.ts";
import { App } from "./ui/App.tsx";
import { deviceIs24h, deviceZone } from "./ui/Settings.tsx";

const ws = await Workspace.open();
const showSample = () => ws.showSample(sampleDocs(wallNow(), deviceZone(), ws.newClock(), { h24: deviceIs24h() }));
if (ws.mode === "sample") showSample();
// Erasing everything lands back on the sample, as a first visit does.
ws.subscribe(() => ws.mode === "sample" && !ws.all().length && showSample());

const watchers = new Set<() => void>();
const ping = () => watchers.forEach((f) => f());
const watch = (f: () => void) => {
  watchers.add(f);
  return () => void watchers.delete(f);
};
const sync = window.claude ? new CloudSync(ws, ping) : __SINGLE__ ? null : new ServerSync(ws, ping);

createRoot(document.getElementById("root")!).render(<App ws={ws} sync={sync} watch={watch} />);
void sync?.connect();

if (!__SINGLE__ && !window.claude && import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("sw.js").catch(() => {});
  // Fetched once the worker is watching, so importing a calendar works offline too.
  void navigator.serviceWorker.ready.then(() => import("../core/ics.ts")).catch(() => {});
}
