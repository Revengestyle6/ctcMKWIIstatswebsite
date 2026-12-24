import { type ReactNode, useId, useRef } from "react";

export default function EditorStatusTooltip({
  id,
  label,
  message,
  align = "right",
  className = "",
  buttonClassName,
  children,
}: {
  id?: string;
  label: string;
  message: string;
  align?: "left" | "right";
  className?: string;
  buttonClassName: string;
  children: ReactNode;
}) {
  const generatedId = useId();
  const tooltipId = id ?? generatedId;
  const tooltip = useRef<HTMLSpanElement>(null);

  function positionTooltip() {
    const tip = tooltip.current;
    const icon = tip?.parentElement;
    const list = tip?.closest("[data-image-extraction-scroll]");
    if (!tip || !icon || !list) return;
    const spaceAbove = icon.getBoundingClientRect().top - list.getBoundingClientRect().top;
    tip.dataset.below = String(spaceAbove < tip.offsetHeight);
  }

  return (
    <span className={`group/status relative inline-flex ${className}`}>
      <button
        type="button"
        aria-label={label}
        aria-describedby={tooltipId}
        onFocus={positionTooltip}
        onMouseEnter={positionTooltip}
        className={`flex h-6 items-center justify-center rounded focus-visible:outline focus-visible:outline-1 focus-visible:outline-blue-300 md:h-5 ${buttonClassName}`}
      >
        {children}
      </button>
      <span
        id={tooltipId}
        ref={tooltip}
        role="tooltip"
        className={`invisible absolute bottom-full z-20 w-max max-w-56 pb-1 group-focus-within/status:visible group-hover/status:visible data-[below=true]:bottom-auto data-[below=true]:top-full data-[below=true]:pb-0 data-[below=true]:pt-1 ${align === "left" ? "left-0" : "right-0"}`}
      >
        <span className="block break-words rounded-md border border-white/15 bg-zinc-900 px-2 py-1.5 text-xs text-gray-100 shadow-lg">
          {message}
        </span>
      </span>
    </span>
  );
}
