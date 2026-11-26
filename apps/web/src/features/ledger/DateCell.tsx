import { useRef, useState, type KeyboardEvent } from "react";
import { ko } from "react-day-picker/locale";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { pad } from "@/lib/format";

/** 손가락으로 쓰는 기기인가 (그러면 칸을 눌러도 자판을 띄우지 않는다: 달력이 자판에 가리지 않게) */
const coarse = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

/**
 * 표의 날짜 칸: 누르면 그 달의 달력이 떠서 날짜를 고른다 (2026-11-24, 사용자가 정함).
 * 달력은 shadcn 의 Popover 와 Calendar (ReUI 의 캘린더 예제 "Date Picker", c-calendar-24 의 구성: 누르면 한 달 달력이 뜬다.
 * 예제는 단추에서 띄우지만 여기는 표의 칸이라, 칸의 입력에 붙여 띄운다).
 * 표는 한 달의 것이므로 그 달만 보이고 달을 넘기지 않는다.
 * 자판으로는 전처럼 며칠인지 숫자를 쳐서 적을 수 있다 (달력이 떠 있어도 커서는 칸에 남는다).
 */
export function DateCell({
  yearMonth,
  value,
  className,
  onType,
  onPick,
  onBlur,
  onKeyDown,
}: {
  /** 표의 달 "2026-11" */
  yearMonth: string;
  /** "2026-11-05" 또는 null */
  value: string | null;
  className?: string;
  /** 숫자를 쳐서 바꿨다 (치는 중이다: 잠깐 뒤에 저장한다) */
  onType: (date: string | null) => void;
  /** 달력에서 골랐다 (바로 저장한다) */
  onPick: (date: string | null) => void;
  onBlur: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [y, m] = yearMonth.split("-").map(Number) as [number, number];
  const lastDay = new Date(y, m, 0).getDate();
  const first = new Date(y, m - 1, 1);
  const pick = (date: string | null) => {
    onPick(date);
    setOpen(false);
    // 고른 뒤에는 커서를 칸으로 돌려준다 (Tab 으로 다음 칸에 갈 수 있게)
    inputRef.current?.focus();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <input
          ref={inputRef}
          inputMode={coarse() ? "none" : "numeric"}
          aria-label="날짜"
          aria-haspopup="dialog"
          aria-expanded={open}
          className={className}
          value={value ? String(Number(value.slice(8))) : ""}
          onClick={() => setOpen(true)}
          onChange={(e) => {
            const day = Number(e.target.value.replace(/\D/g, "").slice(0, 2));
            onType(day >= 1 ? `${yearMonth}-${pad(Math.min(day, lastDay))}` : null);
          }}
          onBlur={onBlur}
          onKeyDown={(e) => {
            // Alt+↓ 로 달력을 연다 (자판만 쓸 때)
            if (e.altKey && e.key === "ArrowDown") {
              e.preventDefault();
              setOpen(true);
              return;
            }
            // 다른 칸으로 옮겨 가면 달력을 거둔다
            if (e.key === "Tab" || e.key === "Enter" || e.key === "ArrowUp" || e.key === "ArrowDown")
              setOpen(false);
            onKeyDown(e);
          }}
        />
      </PopoverAnchor>
      <PopoverContent
        // 표는 커서가 줄 밖으로 나가면 그 줄의 단추 줄을 거둔다: 달력으로 옮겨 간 것은 그 줄을 다루는 중이다 (TableCard 의 onBlur)
        data-row-menu
        align="start"
        sideOffset={4}
        className="w-auto p-0"
        // 커서를 칸에 둔다: 달력이 떠 있어도 숫자를 쳐서 적을 수 있다
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        // 칸을 다시 누른 것은 바깥을 누른 것이 아니다
        onInteractOutside={(e) => {
          if (e.target === inputRef.current) e.preventDefault();
        }}
      >
        <Calendar
          mode="single"
          locale={ko}
          month={first}
          hideNavigation
          showOutsideDays={false}
          disabled={{ before: first, after: new Date(y, m - 1, lastDay) }}
          selected={value ? new Date(y, m - 1, Number(value.slice(8))) : undefined}
          // 고른 날을 다시 누르면 지워진다 (date 가 없다)
          onSelect={(date) => pick(date ? `${yearMonth}-${pad(date.getDate())}` : null)}
        />
        {value && (
          <div className="border-t p-1">
            <Button variant="ghost" size="sm" className="w-full" onClick={() => pick(null)}>
              날짜 지우기
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
