import { useContext, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { Inbox, Check } from "lucide-react";
import { win, openSurface } from "../shared/desktop";
import { readDropPayload } from "../knowledge/capture";
import { Character, Pose, statusLabel } from "./Character";

export function Pet() {
  const { t } = useTranslation();
  const origin = useRef<[number, number] | null>(null);
  const depth = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const [tray, setTray] = useState<"closed" | "over" | "saved" | "error">(
    "closed",
  );

  function flash(next: "saved" | "error") {
    setTray(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setTray("closed"), 1800);
  }

  return (
    <div
      className="pet-stage"
      onDragEnter={(e) => {
        e.preventDefault();
        depth.current += 1;
        window.clearTimeout(timer.current);
        setTray("over");
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setTray("closed");
      }}
      onDrop={(e) => {
        e.preventDefault();
        depth.current = 0;
        const dt = e.dataTransfer;
        void readDropPayload(dt)
          .then(async (payload) => {
            if (!payload) {
              setTray("closed");
              return;
            }
            await invoke("forward_pet_drop", { payload });
            flash("saved");
          })
          .catch(() => flash("error"));
      }}
    >
      <div
        className="pet-tray"
        data-state={tray}
        aria-live="polite"
        aria-hidden={tray === "closed"}
      >
        {tray === "saved" ? <Check size={16} /> : <Inbox size={16} />}
        <span>
          {t(
            tray === "saved"
              ? "traySaved"
              : tray === "error"
                ? "trayFailed"
                : "trayDrop",
          )}
        </span>
      </div>
      <button
        aria-label={t("pet") + " · " + t(statusLabel[useContext(Pose)])}
        className="pet"
        onPointerDown={(e) => {
          if (e.button === 0) {
            origin.current = [e.clientX, e.clientY];
            e.currentTarget.setPointerCapture(e.pointerId);
          }
        }}
        onPointerMove={(e) => {
          const p = origin.current;
          if (
            p &&
            e.buttons === 1 &&
            Math.hypot(e.clientX - p[0], e.clientY - p[1]) > 4
          ) {
            origin.current = null;
            e.currentTarget.releasePointerCapture(e.pointerId);
            void win?.startDragging();
          }
        }}
        onPointerCancel={() => (origin.current = null)}
        onPointerUp={() => {
          if (origin.current) void openSurface(true);
          origin.current = null;
        }}
        onClick={(e) => {
          if (e.detail === 0) void openSurface(true);
        }}
      >
        <Character />
      </button>
    </div>
  );
}
