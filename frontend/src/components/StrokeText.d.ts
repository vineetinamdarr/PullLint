import type { ReactElement } from "react";

export interface StrokeTextProps {
  text: string;
  fontSize?: number;
  fontWeight?: number;
  letterSpacing?: number;
  fontFamily?: string;
  strokeColor?: string;
  fillColor?: string;
  strokeWidth?: number;
  duration?: number;
  fillMode?: "wipe" | "fade" | "none";
  trigger?: "mount" | "hover";
  hoverRedraw?: boolean;
  className?: string;
}

declare function StrokeText(props: StrokeTextProps): ReactElement;
export default StrokeText;
