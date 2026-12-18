import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { native, pet } from "./shared/desktop";
import { initialize } from "./chat/workspace";
import "./app/styles.css";

const isPrototype =
  !native &&
  import.meta.env.DEV &&
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("prototype") === "1";

async function launch() {
  if (native && !pet) {
    // An unhandled file drop must not navigate the main webview away from the app.
    const preventFileNavigation = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", preventFileNavigation);
    window.addEventListener("drop", preventFileNavigation);
  }
  if (isPrototype) {
    const { PrototypeApp } = await import("./prototype/PrototypeApp");
    createRoot(document.getElementById("root")!).render(<PrototypeApp />);
    return;
  }
  if (native && !pet) await initialize();
  createRoot(document.getElementById("root")!).render(<App />);
}
void launch();
