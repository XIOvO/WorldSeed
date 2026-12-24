/// <reference types="vite/client" />
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
async function start() {
  const root = createRoot(document.getElementById("root")!);
  if (location.pathname === "/debug" && document.querySelector("[data-inspector]")) {
    const { DebugPanel } = await import("./debug/DebugPanel.tsx");
    root.render(<DebugPanel />);
  } else {
    const [ { App } ] = await Promise.all([import("./App.tsx"), import("./styles.css")]);
    root.render(<StrictMode><App /></StrictMode>);
  }
}
void start();
