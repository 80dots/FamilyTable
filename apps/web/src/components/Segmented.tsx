import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface Option<T extends string> {
  value: T;
  label: ReactNode;
}

/** 둘셋 가운데 하나를 고르는 나란한 버튼 (라디오 묶음) */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  fit = false,
  className,
}: {
  /** 화면에는 보이지 않는, 이 묶음의 이름 */
  label: string;
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
  /**
   * 버튼의 너비를 같게 나누지 않고 글의 길이를 따르게 한다 (남는 자리는 고루 나눈다).
   * 고를 것이 많고 이름의 길이가 다를 때 쓴다: 좁은 화면에서 긴 이름이 잘리지 않는다
   */
  fit?: boolean;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn("bg-muted flex rounded-lg p-0.5", className)}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "focus-visible:ring-ring/50 flex min-h-7 items-center justify-center gap-1.5 rounded-md text-sm font-medium outline-none focus-visible:ring-[3px] [&_svg]:size-4",
            fit ? "flex-auto px-2 whitespace-nowrap sm:px-3" : "flex-1 px-3",
            value === o.value ? "bg-background shadow-sm" : "text-muted-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
