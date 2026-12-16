import { useContext, useRef } from "react";
import { useTranslation } from "react-i18next";
import { win, openSurface } from "../shared/desktop";
import { Character, Pose, statusLabel } from "./Character";

export function Pet() {
  const { t } = useTranslation();
  const origin = useRef<[number, number] | null>(null);
  return (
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
  );
}
