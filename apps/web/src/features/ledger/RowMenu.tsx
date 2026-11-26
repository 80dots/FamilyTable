import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { BetweenHorizontalEnd, BetweenHorizontalStart, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";

export type RowMenuAction = "insert-above" | "insert-below" | "delete";

const ITEMS: { action: RowMenuAction; label: string; icon: typeof Trash2; danger?: boolean }[] = [
  { action: "insert-above", label: "위에 행 삽입", icon: BetweenHorizontalStart },
  { action: "insert-below", label: "아래에 행 삽입", icon: BetweenHorizontalEnd },
  { action: "delete", label: "행 삭제", icon: Trash2, danger: true },
];

/**
 * 표의 칸에서 오른쪽 클릭하면 뜨는 메뉴 (손가락으로는 칸을 누르면 그 줄 아래에 나오는 단추 줄을 쓴다).
 * 누른 자리에 띄우되 화면 밖으로 나가지 않게 한다. 바깥을 누르거나 Esc, 화면이 밀리면 닫힌다.
 */
export function RowMenu({
  x,
  y,
  onPick,
  onClose,
}: {
  /** 누른 자리 (화면 좌표) */
  x: number;
  y: number;
  onPick: (action: RowMenuAction) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  // 메뉴의 크기를 알고 나서, 화면 오른쪽·아래로 넘치면 안쪽으로 당긴다
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(x, window.innerWidth - width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - height - 4)),
    });
    // 첫 항목으로 간다 (화살표와 Enter 로 고를 수 있게)
    el.querySelector<HTMLButtonElement>("button")?.focus();
  }, [x, y]);

  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    // 메뉴를 띄운 그 누름(오른쪽 클릭)이 끝난 뒤부터 바깥 누름을 본다
    const timer = window.setTimeout(
      () => document.addEventListener("pointerdown", outside, true),
      0,
    );
    window.addEventListener("scroll", onClose, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", onClose, true);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = (at + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label="행"
      // 표 카드가 이 메뉴로 옮겨 간 커서를 알아본다 (그 줄을 다루는 중이므로 줄을 고른 채로 둔다)
      data-row-menu
      className="bg-popover text-popover-foreground fixed z-50 min-w-44 rounded-lg border p-1 shadow-lg"
      style={pos}
      onKeyDown={onKeyDown}
      // 메뉴 위에서의 오른쪽 클릭이 브라우저 메뉴를 띄우지 않게 한다
      onContextMenu={(e) => e.preventDefault()}
    >
      {ITEMS.map((item) => (
        <button
          key={item.action}
          type="button"
          role="menuitem"
          onClick={() => {
            onPick(item.action);
            onClose();
          }}
          className={cn(
            "hover:bg-accent focus-visible:bg-accent flex min-h-10 w-full items-center gap-2.5 rounded-md px-3 text-left text-sm outline-none [&_svg]:size-4",
            item.danger && "text-destructive",
          )}
        >
          <item.icon />
          {item.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
