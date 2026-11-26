import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/** 한 번에 보여 주는 후보 수 */
const MAX_MATCHES = 6;

/** 적은 글로 시작하는 것을 먼저, 그다음 글이 들어 있는 것. 적은 글과 똑같은 것은 뺀다 */
function match(value: string, options: string[]): string[] {
  const q = value.trim().toLowerCase();
  if (!q) return [];
  const starts: string[] = [];
  const contains: string[] = [];
  for (const o of options) {
    const lower = o.toLowerCase();
    if (lower === q) continue;
    if (lower.startsWith(q)) starts.push(o);
    else if (lower.includes(q)) contains.push(o);
    if (starts.length >= MAX_MATCHES) break;
  }
  return [...starts, ...contains].slice(0, MAX_MATCHES);
}

/**
 * 표의 글 칸 (이름·내용). 글자를 치면 전에 적었던 값 가운데 맞는 것을 아래에 보여 준다.
 *  - Enter 를 누르면 첫 번째 후보가 들어간다 (↓ 로 다른 후보를 골랐으면 그것이). 눌러서 고를 수도 있다
 *  - 후보를 쓰지 않으려면 Esc 로 목록을 닫는다
 *  - 목록이 없을 때의 Enter·화살표는 평소처럼 줄을 옮겨 간다 (onRowKey)
 * 후보 목록은 표 밖(body)에 그린다: 표는 옆으로 밀리는 상자 안에 있어 그 안에 그리면 잘린다.
 */
export function SuggestInput({
  value,
  options,
  onChange,
  onFocus,
  onBlur,
  onPick,
  onRowKey,
  className,
  "aria-label": ariaLabel,
}: {
  value: string;
  /** 전에 적었던 값들 (앞의 것일수록 먼저 보여 준다) */
  options: string[];
  onChange: (value: string) => void;
  onFocus?: () => void;
  onBlur: () => void;
  /** 후보를 골랐다 (onChange 로 그 값을 넣은 바로 뒤에 부른다) */
  onPick?: (value: string) => void;
  /** 후보 목록이 쓰지 않은 키 (줄 옮기기) */
  onRowKey: (e: KeyboardEvent<HTMLInputElement>) => void;
  className?: string;
  "aria-label": string;
}) {
  const [open, setOpen] = useState(false);
  /** 화살표로 고른 후보. -1 이면 아직 칸에 있다 */
  const [active, setActive] = useState(-1);
  const [box, setBox] = useState<DOMRect | null>(null);
  const matches = useMemo(() => (open ? match(value, options) : []), [open, value, options]);
  const showing = open && box !== null && matches.length > 0;

  // 화면이 밀리거나 크기가 바뀌면 목록의 자리가 어긋난다 → 닫는다
  useEffect(() => {
    if (!showing) return;
    const close = () => setOpen(false);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [showing]);

  function pick(option: string) {
    onChange(option);
    onPick?.(option);
    setOpen(false);
    setActive(-1);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // 한글을 조합하는 중의 키는 글자를 만드는 데 쓰인다
    if (e.nativeEvent.isComposing) return;
    if (showing) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((i) => (i + 1) % matches.length);
        return;
      }
      if (e.key === "ArrowUp" && active >= 0) {
        e.preventDefault();
        setActive((i) => i - 1);
        return;
      }
      if (e.key === "Enter") {
        // Enter: 화살표로 고른 후보를, 고르지 않았으면 첫 번째 후보를 넣는다. 칸에는 그대로 머문다
        // (후보가 아닌 새 값을 그대로 두려면 Esc 로 목록을 닫는다)
        e.preventDefault();
        pick(matches[Math.max(active, 0)]!);
        return;
      }
      if (e.key === "Tab" && active >= 0) {
        // Tab: 화살표로 고른 후보가 있으면 넣고 다음 칸으로 간다
        pick(matches[active]!);
        return;
      }
      if (e.key === "Escape") {
        setOpen(false);
        return;
      }
    }
    onRowKey(e);
  }

  // 화면 아래쪽(휴대폰은 자판 위)에 자리가 없으면 칸 위에 띄운다
  const above = box !== null && box.bottom + 220 > window.innerHeight && box.top > 220;

  return (
    <>
      <input
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={showing}
        aria-autocomplete="list"
        autoComplete="off"
        className={className}
        maxLength={100}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setBox(e.target.getBoundingClientRect());
          setOpen(true);
          setActive(-1);
        }}
        onFocus={onFocus}
        onBlur={() => {
          setOpen(false);
          onBlur();
        }}
        onKeyDown={onKeyDown}
      />
      {showing &&
        createPortal(
          <ul
            role="listbox"
            aria-label={`${ariaLabel} 후보`}
            className="bg-popover text-popover-foreground fixed z-50 max-h-60 overflow-auto rounded-md border py-1 shadow-md"
            style={{
              left: Math.max(4, Math.min(box.left, window.innerWidth - 204)),
              minWidth: Math.max(box.width, 160),
              maxWidth: Math.min(320, window.innerWidth - 8),
              ...(above ? { bottom: window.innerHeight - box.top + 2 } : { top: box.bottom + 2 }),
            }}
          >
            {matches.map((m, i) => (
              <li
                key={m}
                role="option"
                aria-selected={i === active}
                // 눌렀다 뗄 때(click) 고른다: 닿는 순간에 고르면 휴대폰에서 목록을 밀려고 댄 손가락이 그 줄을 골라 버린다
                // (2026-11-25, 사용자가 정함: 휴대폰에서는 탭으로 동작해야 한다).
                // mousedown 의 기본 동작은 막는다: 눌러도 칸의 커서가 빠져나가지 않게 (빠져나가면 목록이 먼저 닫힌다.
                // 손가락으로 톡 눌렀을 때도 브라우저가 이 이벤트를 보내고, 목록을 밀 때는 보내지 않는다)
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(m)}
                className={cn(
                  "cursor-pointer truncate px-3 py-2 text-sm",
                  i === active
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-muted/50 transition-colors",
                )}
              >
                {m}
              </li>
            ))}
          </ul>,
          document.body,
        )}
    </>
  );
}
