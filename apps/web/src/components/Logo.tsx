import { cn } from "@/lib/utils";

/** 선만 있는 그림 (투명한 바탕). packaging/spk/gen-icons.mjs 가 앱 아이콘의 원본에서 만든다 (pnpm icons) */
const MARK = "url(/icons/mark_128.png) center / contain no-repeat";

/**
 * 앱 아이콘과 같은 그림: 책의 선 그림.
 * 그림을 가림막으로 써서 선을 글자색으로 칠한다 (밝은 화면에서는 검은 선, 어두운 화면에서는 흰 선)
 */
export function Logo({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("bg-foreground inline-block size-8 shrink-0", className)}
      style={{ mask: MARK, WebkitMask: MARK }}
    />
  );
}
