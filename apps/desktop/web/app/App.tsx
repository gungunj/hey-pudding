import { useEffect, useState } from "react";
import i18n, { language } from "../shared/i18n";
import { native, pet } from "../shared/desktop";
import { useSession } from "../chat/session";
import { useWiki } from "../knowledge/wiki";
import { useModel } from "@agent-runtime/pi/models";
import type { PuddingState } from "../companion/PuddingAvatar";
import { Pose } from "../companion/Character";
import { Pet } from "../companion/Pet";
import { MainWindow } from "./MainWindow";

function readPose(): PuddingState {
  const value = localStorage.getItem("pose");
  return value === "trip" ||
    value === "writing" ||
    value === "working" ||
    value === "waiting" ||
    value === "study"
    ? value
    : "idle";
}
export function App() {
  const confirmed = useSession((s) => s.trip?.confirmed);
  const [petPose, setPetPose] = useState(readPose);
  const indexing = useWiki((s) => s.pending.length > 0);
  const [saving, setSaving] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const activity = useModel((s) =>
    s.run?.preview ? "waiting" : s.run ? "working" : undefined,
  );

  const [paused, setPaused] = useState(
    localStorage.getItem("paused") === "true",
  );
  useEffect(() => {
    function sync() {
      setPetPose(readPose());
      setPaused(localStorage.getItem("paused") === "true");
      void i18n.changeLanguage(language());
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  useEffect(() => {
    document.documentElement.lang = i18n.language;
    const update = (lang: string) => {
      document.documentElement.lang = lang;
    };
    i18n.on("languageChanged", update);
    return () => {
      i18n.off("languageChanged", update);
    };
  }, []);
  const pose: PuddingState = paused
    ? "idle"
    : pet
      ? petPose
      : activity === "working"
        ? "working"
        : capturing || indexing
          ? "study"
          : saving
            ? "writing"
            : (activity ?? (confirmed ? "trip" : "idle"));
  useEffect(() => {
    if (native && !pet) localStorage.setItem("pose", pose);
  }, [pose]);
  return (
    <Pose.Provider value={pose}>
      <div className={paused ? "paused" : ""}>
        {pet ? (
          <Pet />
        ) : (
          <MainWindow
            onSaving={setSaving}
            onCapturing={setCapturing}
            paused={paused}
            toggle={() => {
              localStorage.setItem("paused", String(!paused));
              setPaused(!paused);
            }}
          />
        )}
      </div>
    </Pose.Provider>
  );
}
