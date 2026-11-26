import { useId, useMemo, useState } from "react";
import { format } from "date-fns";
import { ko as koFormat } from "date-fns/locale";
import { ko } from "react-day-picker/locale";
import { CalendarIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { dayString } from "@/lib/format";

/**
 * 날짜를 고르는 두 가지. 달력은 ReUI 의 캘린더 예제들의 구성이다 (shadcn 의 Calendar 위에).
 *  - DayPicker: 창 안의 한 달 달력에서 날짜 하나를 고른다. 예제 "Basic"(c-calendar-1).
 *    무엇이 있는 날인지 점으로 알려 주고, 날짜를 누르면 바로 고르고 닫는다
 *  - DateField: 단추를 누르면 한 달 달력이 떠서 날짜를 고른다. 예제 "Date Picker"(c-calendar-24)
 * 날짜는 "2026-11-23" 꼴의 글자로 주고받는다 (이 기기의 시간).
 */

const toDay = dayString;
const toDate = (day: string) =>
  new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));

export function DayPicker({
  open,
  onOpenChange,
  title,
  value,
  marked,
  max,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** 지금 고른 날짜. 없으면 null */
  value: string | null;
  /** 점으로 표시할 날짜들 (기록이 있는 날) */
  marked: ReadonlySet<string>;
  /** 고를 수 있는 마지막 날짜 (오늘) */
  max: string;
  onPick: (day: string) => void;
}) {
  const markedDates = useMemo(() => [...marked].map(toDate), [marked]);
  // 처음 보이는 달: 고른 날짜가 있으면 그 달, 없으면 표시가 있는 가장 최근의 달, 그것도 없으면 이번 달
  const start = value ?? [...marked].sort().at(-1) ?? max;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>점이 있는 날에 기록이 있습니다.</DialogDescription>
        </DialogHeader>
        <Card className="mx-auto w-fit p-0">
          <CardContent className="p-0">
            <Calendar
              // 열 때마다 처음 보일 달을 다시 정한다
              key={`${open}-${start}`}
              mode="single"
              locale={ko}
              selected={value ? toDate(value) : undefined}
              defaultMonth={toDate(start)}
              endMonth={toDate(max)}
              disabled={{ after: toDate(max) }}
              modifiers={{ marked: markedDates }}
              modifiersClassNames={{
                // 기록이 있는 날의 점 (고른 날 위에서는 바탕과 대비되는 색으로)
                marked:
                  "after:bg-primary after:pointer-events-none after:absolute after:bottom-0.5 after:left-1/2 after:size-1 after:-translate-x-1/2 after:rounded-full data-[selected=true]:after:bg-primary-foreground",
              }}
              onSelect={(date) => {
                if (!date) return;
                onPick(toDay(date));
                onOpenChange(false);
              }}
            />
          </CardContent>
        </Card>
      </DialogContent>
    </Dialog>
  );
}

export function DateField({
  id,
  value,
  onChange,
  placeholder = "날짜 고르기",
  className,
}: {
  id?: string;
  /** 고른 날짜. 없으면 null */
  value: string | null;
  onChange: (day: string) => void;
  placeholder?: string;
  className?: string;
}) {
  const fallbackId = useId();
  const [open, setOpen] = useState(false);
  const date = value ? toDate(value) : undefined;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          className={cn("group/pick-date justify-between", className)}
          id={id ?? fallbackId}
          variant="outline"
        >
          <span className={cn("truncate", !date && "text-muted-foreground")}>
            {date ? format(date, "PPP", { locale: koFormat }) : placeholder}
          </span>
          <CalendarIcon
            aria-hidden="true"
            className="opacity-60 transition-opacity group-hover/pick-date:opacity-100"
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-0">
        <Calendar
          mode="single"
          locale={ko}
          selected={date}
          defaultMonth={date}
          onSelect={(next) => {
            if (!next) return;
            onChange(toDay(next));
            // 고르면 닫는다 (창 안에서 한 번 더 누르지 않게)
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
