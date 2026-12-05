import { useState } from "react";

export interface ResizeHandleProps {
  side: "left" | "right";
  width: number;
  min: number;
  max: number;
  label: string;
  onChange: (width: number) => void;
}

export function ResizeHandle({
  side,
  width,
  min,
  max,
  label,
  onChange,
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);

  function handleMouseDown(event: React.MouseEvent<HTMLDivElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const direction = side === "left" ? 1 : -1;
    setDragging(true);

    const move = (moveEvent: MouseEvent) => {
      const upper = Math.min(max, window.innerWidth - 16);
      const next = Math.min(
        upper,
        Math.max(min, startWidth + direction * (moveEvent.clientX - startX)),
      );
      onChange(next);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setDragging(false);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      onMouseDown={handleMouseDown}
      className={`w-[3px] shrink-0 cursor-col-resize transition-colors ${
        dragging ? "bg-primary" : "bg-transparent hover:bg-primary/60"
      }`}
    />
  );
}
