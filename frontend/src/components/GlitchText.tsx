import "./GlitchText.css";

interface GlitchTextProps {
  text: string;
  className?: string;
}

export function GlitchText({ text, className = "" }: GlitchTextProps) {
  return (
    <span className={`glitch-text ${className}`} data-text={text}>
      <span className="glitch-text__base">{text}</span>
    </span>
  );
}
