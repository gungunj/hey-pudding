import "./avatar.css";
import { useId } from "react";

export type PuddingState =
  | "idle"
  | "trip"
  | "study"
  | "working"
  | "waiting"
  | "writing";

export function PuddingAvatar({
  state = "idle",
  size,
  animate = true,
  className = "",
}: {
  state?: PuddingState;
  size?: number;
  animate?: boolean;
  className?: string;
}) {
  const uid = useId().replace(/:/g, "");
  const custardId = `custard-${uid}`;
  const syrupId = `syrup-${uid}`;

  return (
    <span
      className={`pa-avatar ${animate ? "pa-anim" : ""} ${className}`}
      data-state={state}
      style={size ? { width: size, height: Math.round(size * 0.9) } : undefined}
      aria-hidden
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 200 180"
        width="200"
        height="180"
      >
        <defs>
          <linearGradient id={custardId} x2="0" y2="1">
            <stop stopColor="#ffdf83" />
            <stop offset=".56" stopColor="#fff3c5" />
            <stop offset=".93" stopColor="#ffdf8d" />
            <stop offset="1" stopColor="#efb756" />
          </linearGradient>
          <linearGradient id={syrupId} x2=".2" y2="1">
            <stop stopColor="#a54d16" />
            <stop offset=".68" stopColor="#e88a28" />
            <stop offset="1" stopColor="#ffb23d" />
          </linearGradient>
        </defs>

        {/* Ground shadow */}
        <ellipse cx="100" cy="154" rx="76" ry="11" fill="#995626" opacity=".14" />

        <g
          stroke="#643317"
          strokeWidth="4"
          strokeLinejoin="round"
          strokeLinecap="round"
        >
          {/* Feet */}
          <g fill="#ffe6a1">
            <ellipse cx="66" cy="149" rx="16" ry="9" />
            <ellipse cx="134" cy="149" rx="16" ry="9" />
          </g>

          {/* Locked Pudding Body Chassis */}
          <g className="pa-body">
            <path
              fill={`url(#${custardId})`}
              d="M44 48C51 22 146 21 155 48L177 115C191 164 9 164 23 115Z"
            />
            <path
              fill={`url(#${syrupId})`}
              d="M42 57C45 36 58 28 99 27S155 36 158 57Q157 66 148 63C139 60 148 84 134 80S129 58 114 63Q92 71 79 63T63 67C59 81 41 75 42 57Z"
            />
            {/* Gloss highlights */}
            <path
              d="M64 43q6-4 18-5m9 0h2"
              stroke="#fff2c5"
              strokeWidth="6"
              fill="none"
            />
            <path d="M39 98l4-13" stroke="#fffbea" strokeWidth="7" />

            {/* Cheeks */}
            <g stroke="none" fill="#ff9a7e" opacity=".88">
              <ellipse cx="56" cy="111" rx="11.5" ry="5.5" />
              <ellipse cx="144" cy="111" rx="11.5" ry="5.5" />
            </g>

            {/* Eyes */}
            <g className="pa-eyes" fill="#482614" stroke="none">
              <ellipse cx="71" cy="97" rx="6.5" ry="9" />
              <ellipse cx="129" cy="97" rx="6.5" ry="9" />
              <circle cx="69" cy="94" r="2" fill="white" />
              <circle cx="127" cy="94" r="2" fill="white" />
            </g>

            {/* Mouth */}
            {state === "working" ? (
              <path d="M93 106h14" fill="none" />
            ) : (
              <path d="M91 104q8 11 18 0" fill="none" />
            )}

            {/* State Layer: WORKING (Headphones + focus pulse) */}
            {state === "working" && (
              <g className="pa-prop-working">
                <path
                  d="M37 86C38 22 162 22 163 86"
                  fill="none"
                  stroke="#643317"
                  strokeWidth="5"
                />
                <rect
                  x="24"
                  y="78"
                  width="18"
                  height="30"
                  rx="8"
                  fill="#e88a28"
                />
                <rect
                  x="158"
                  y="78"
                  width="18"
                  height="30"
                  rx="8"
                  fill="#e88a28"
                />
                <path
                  d="M174 44q8-7 0-14M183 48q11-11 0-22"
                  fill="none"
                  stroke="#d47f24"
                  strokeWidth="3.5"
                />
              </g>
            )}

            {/* State Layer: STUDY (Round glasses + open book) */}
            {state === "study" && (
              <g className="pa-prop-study">
                <g fill="rgba(255,255,255,0.28)" strokeWidth="3.2">
                  <circle cx="71" cy="97" r="15" />
                  <circle cx="129" cy="97" r="15" />
                  <path d="M86 97h28" fill="none" />
                </g>
                <g strokeWidth="3.2">
                  <path
                    fill="#f8f4ea"
                    d="M48 124q26-7 52 3 26-10 52-3l-5 36q-23-7-47 2-24-9-47-2Z"
                  />
                  <path d="M100 127v35" stroke="#9c7c5c" strokeWidth="2.5" />
                  <path
                    d="M60 137h26M60 146h22M114 137h26M114 146h20"
                    stroke="#b7a796"
                    strokeWidth="2.4"
                  />
                </g>
              </g>
            )}

            {/* State Layer: TRIP (Folded coastal map) */}
            {state === "trip" && (
              <g className="pa-prop-trip" strokeWidth="3">
                <path
                  fill="#ddedcf"
                  d="M47 117l36 6 32-7 38 7-5 44-34-7-32 8-31-7Z"
                />
                <path
                  d="M83 124l-1 42m33-48-1 41"
                  stroke="#9fb89d"
                  strokeWidth="2"
                />
                <path
                  fill="#89c9cf"
                  stroke="none"
                  d="M53 151q14-9 21-5t15 9l-9 10-27-6Z"
                />
                <path
                  d="M65 139q11-12 24-1t32 3"
                  fill="none"
                  stroke="#9c6441"
                  strokeDasharray="4 5"
                />
                <path
                  fill="#ee7147"
                  stroke="#9e4521"
                  d="M127 145q-16-16-3-19 16-1 3 19Z"
                />
                <circle fill="#fff4c4" stroke="none" cx="126" cy="132" r="3" />
              </g>
            )}

            {/* State Layer: WRITING (Notebook + yellow pencil) */}
            {state === "writing" && (
              <g className="pa-prop-writing" strokeWidth="3.2">
                <rect
                  x="56"
                  y="124"
                  width="82"
                  height="38"
                  rx="7"
                  fill="#fffdf8"
                />
                <path
                  d="M68 136h36M68 146h28"
                  stroke="#b7a796"
                  strokeWidth="2.5"
                />
                <g className="pa-pencil">
                  <path
                    d="M122 146l28-30 9 8-28 30-12 3Z"
                    fill="#ffcf56"
                  />
                  <path d="M144 122l9 8" stroke="#643317" strokeWidth="2.5" />
                  <circle cx="119" cy="150" r="2" fill="#643317" stroke="none" />
                </g>
              </g>
            )}

            {/* Hands */}
            <g fill="#ffe8a6">
              <path d="M37 134c-7-16 18-23 21-7q1 7-5 10" />
              {state === "waiting" ? (
                <path
                  className="pa-hand-raised"
                  d="M150 112c6-26 24-22 20-4q-3 12-14 14"
                />
              ) : (
                <path
                  className="pa-hand"
                  d="M146 132c-10-14 12-29 18-12q2 7-4 13"
                />
              )}
            </g>
          </g>
        </g>

        {/* Accent sparkles / waiting indicator */}
        {state === "waiting" ? (
          <g className="pa-wait-badge">
            <circle cx="172" cy="36" r="14" fill="#d47f24" />
            <path
              d="M172 29v9M172 42v1"
              stroke="#fff"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
          </g>
        ) : (
          <path
            fill="#ffb022"
            opacity={state === "idle" ? 0.65 : 0.95}
            d="M172 19q1 15 11 16-10 1-11 16-2-15-12-16 10-1 12-16M27 52q1 11 9 12-8 1-9 12-1-11-9-12 8-1 9-12"
          />
        )}
      </svg>
    </span>
  );
}
