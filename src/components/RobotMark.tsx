import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { avatarMarks, type AvatarKind } from "@/lib/avatar-marks";
import { VELA_COLORS, type VelaColor, type VelaState } from "@/lib/mascot";
import { ROBOT_GEOMETRY, type RobotCrop } from "@/lib/robot-geometry";
import { usePrefersReducedMotion } from "./mascot-clock";
import { ACTIVE_STATES } from "./mascot-motion";

export type RobotMarkHandle = {
  blink: () => void;
  spin: (durationMs?: number) => void;
  setExpression: (index: number) => void;
};

const files = import.meta.glob<string>("../assets/robot/*.webp", { eager: true, query: "?url", import: "default" });
const picture = (crop: RobotCrop, color: VelaColor) => files[`../assets/robot/${crop}-${color}.webp`];

export const FACE_ONLY_BELOW = 37;

const rgb = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

/** The pictured colour closest to a custom one. */
export function nearestRobotColor(hex: string): VelaColor {
  const wanted = rgb(hex);
  const distance = (color: string) => rgb(color).reduce((sum, part, at) => sum + (part - wanted[at]!) ** 2, 0);
  return (Object.entries(VELA_COLORS) as [VelaColor, string][])
    .reduce((best, next) => (distance(next[1]) < distance(best[1]) ? next : best))[0];
}

type Eyes = "open" | "closed" | "happy" | "wide";
const CLOSED = new Set<VelaState>(["sleeping", "drowsy", "bored", "powering-down"]);
const HAPPY = new Set<VelaState>(["happy", "laughing", "celebrate", "proud", "playful", "excited"]);
const WIDE = new Set<VelaState>(["surprised", "scared", "alerting", "notifying"]);

function eyesFor(state: VelaState): Eyes {
  if (CLOSED.has(state)) return "closed";
  if (HAPPY.has(state)) return "happy";
  return WIDE.has(state) ? "wide" : "open";
}

function eyePath(eyes: Eyes, x: number, y: number, unit: number): string {
  if (eyes === "closed") return `M${x - unit} ${y}H${x + unit}`;
  if (eyes === "happy") return `M${x - unit} ${y + unit * 0.5}Q${x} ${y - unit * 1.1} ${x + unit} ${y + unit * 0.5}`;
  return `M${x} ${y - unit * 0.5}V${y + unit * 0.5}`;
}

export type RobotMarkProps = {
  color: VelaColor;
  eyeColor?: string;
  size?: number;
  state?: VelaState;
  animated?: boolean;
  label?: string;
  kind?: AvatarKind;
};

function RobotMarkComponent(
  { color, eyeColor = "#f4fffb", size = 44, state = "idle", animated, label, kind }: RobotMarkProps,
  ref: Ref<RobotMarkHandle>,
) {
  const root = useRef<SVGSVGElement>(null);
  const face = useRef<SVGGElement>(null);
  const still = usePrefersReducedMotion();
  const active = !still && (animated ?? ACTIVE_STATES.has(state)) && !CLOSED.has(state);
  const [running, setRunning] = useState(false);
  useEffect(() => setRunning(active), [active]);
  useImperativeHandle(ref, () => ({
    blink: () => { if (!still) face.current?.animate?.([{ opacity: 1 }, { opacity: 0 }, { opacity: 1 }], { duration: 220 }); },
    spin: (duration = 800) => {
      if (!still) root.current?.animate?.([{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }], { duration, easing: "cubic-bezier(0.32,0.72,0,1)" });
    },
    setExpression: () => {},
  }));
  const crop: RobotCrop = size < FACE_ONLY_BELOW ? "face" : "full";
  const { path, eyes } = ROBOT_GEOMETRY[crop];
  const unit = crop === "face" ? 5.6 : 3.4;
  const look = eyesFor(state);
  const weight = unit * (look === "wide" ? 1.7 : look === "open" ? 1.2 : 0.8);
  return (
    <span {...avatarMarks(kind, "mascot")} className="inline-flex shrink-0">
      <svg
        ref={root}
        viewBox="0 0 100 100"
        width={`${size}px`}
        height={`${size}px`}
        data-robot={crop}
        role={label ? "img" : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
      >
        <image href={picture(crop, color)} width={100} height={100} />
        {running && (
          <path d={path} pathLength={100} fill="none" stroke="#ffffff" strokeOpacity={0.9} strokeWidth={unit * 0.55} strokeLinecap="round" strokeDasharray="14 86">
            <animate attributeName="stroke-dashoffset" from="100" to="0" dur="2.2s" repeatCount="indefinite" />
          </path>
        )}
        <g ref={face} fill="none" stroke={eyeColor} strokeWidth={weight} strokeLinecap="round">
          {eyes.map(([x, y]) => <path key={x} d={eyePath(look, x!, y!, unit)} />)}
        </g>
      </svg>
    </span>
  );
}

export const RobotMark = forwardRef(RobotMarkComponent);
