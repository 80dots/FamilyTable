import { Empty as EmptyBox, EmptyContent, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CopyPlus,
  FileSpreadsheet,
  Lightbulb,
  Loader2,
  Plus,
  Send,
  Settings,
  Sparkles,
  Tags,
  X,
} from "lucide-react";
import {
  LEDGER_TREND_MONTHS_DEFAULT,
  LEDGER_TREND_MONTHS_MAX,
  summarizeLedger,
  type LedgerAutocomplete,
  type LedgerCategory,
  type LedgerNameDefault,
  type LedgerTable,
} from "@famtable/shared";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { useIsAdmin } from "@/app/auth";
import { currentYearMonth, isYearMonth, monthLabel, shiftMonth, won } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Alert, AlertAction, AlertDescription } from "@/components/reui/alert";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { AdviceDialog } from "./AdviceDialog";
import { ImportDialog } from "./ImportDialog";
import { Segmented } from "@/components/Segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Summary } from "./parts";

// 차트(recharts)는 크다: 통계를 열 때에야 받는다
const TrendChart = lazy(() => import("./TrendChart"));
// 대출과 자산은 그 보기를 열 때에야 받는다
const LoansView = lazy(() => import("./LoansView"));
const AssetsView = lazy(() => import("./AssetsView"));
import { monthKey, useLiveTables } from "./store";
import { TableCard } from "./TableCard";
import { LOANS_KEY } from "./LoanPick";
import { MergeDialog } from "./MergeDialog";
import { TableDialog, type TableTarget } from "./TableDialog";
import { useAiStatus } from "@/hooks/use-status";

type View = "mine" | "family" | "stats" | "loans" | "assets";
const VIEW_LABELS: Record<View, string> = {
  mine: "내 가계부",
  family: "통합 가계부",
  stats: "가계부 통계",
  loans: "대출",
  assets: "자산",
};
const VIEWS: View[] = ["mine", "family", "stats", "loans", "assets"];

function Loading() {
  return <ListSkeleton />;
}

function ErrorText({ error }: { error: unknown }) {
  return (
    <p role="alert" className="text-destructive text-sm">
      {errorMessage(error)}
    </p>
  );
}

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <EmptyBox className="border border-dashed">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>{children}</EmptyContent>
    </EmptyBox>
  );
}

/**
 * 보는 달을 고른다. 화면 가운데에 놓는다 (2026-11-25, 사용자가 정함).
 * 세 칸으로 나눠 가운데 칸에 ‹ 달 › 을 두고, '이번 달' 단추는 오른쪽 칸에 둔다: 단추가 생겨도 달은 가운데에 그대로 있다.
 *
 * 년과 월은 저마다 눌러서 고른다 (2026-11-25, 사용자가 정함: 년을 누르면 년도를, 월을 누르면 그 해의 열두 달 가운데 하나를.
 * 모양은 드롭다운 목록). ReUI 에는 년 · 월만 고르는 부품이 없어, 달력 예제 "Month and year selection" (c-calendar-8) 이
 * 년과 월을 고르는 구성을 따른다: shadcn 의 Select 둘. 테두리 없이 제목의 글자 크기로 두어 전과 같은 자리 · 같은 글로 보인다
 */
const YEARS_BACK = 5;
/** 고를 수 있는 해: 올해의 다섯 해 전부터 다음 해까지. 보고 있는 해가 그 밖이면 거기까지 늘린다 */
function yearChoices(shown: number): number[] {
  const now = Number(currentYearMonth().slice(0, 4));
  const first = Math.min(now - YEARS_BACK, shown);
  const last = Math.max(now + 1, shown);
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
/**
 * 제목처럼 보이는 Select 의 단추: 테두리와 바탕 없이, 누를 수 있다는 것은 화살표와 올렸을 때의 바탕으로 알린다.
 * 휴대폰에서는 화살표를 빼고 여백을 줄인다: 화살표까지 두면 가운데 묶음이 넓어져, 옆의 "이번 달" 단추가 있을 때 달이 가운데에서 밀린다
 */
const TITLE_SELECT =
  "hover:bg-accent dark:hover:bg-accent h-9 gap-1 border-0 bg-transparent px-2 text-lg font-semibold shadow-none max-sm:px-1.5 dark:bg-transparent max-sm:[&_svg]:hidden";

/**
 * 년과 월의 드롭다운 한 쌍: 달 하나를 고른다. 달 고르기와 통계의 기간 고르기(시작 달 · 끝 달)가 함께 쓴다.
 * name 은 화면을 읽어 주는 도구에 알릴 이름의 앞말 ("시작", "끝". 달 고르기에서는 비운다)
 */
function YearMonthSelect({
  value,
  onChange,
  name = "",
}: {
  value: string;
  onChange: (ym: string) => void;
  name?: string;
}) {
  const [year, month] = value.split("-").map(Number) as [number, number];
  const pick = (y: number, m: number) => onChange(`${y}-${String(m).padStart(2, "0")}`);
  const label = (what: string) => (name ? `${name} ${what}` : what);
  return (
    <div className="flex items-center">
      {/* 년: 누르면 년도의 목록 (달은 그대로 둔다) */}
      <Select value={String(year)} onValueChange={(v) => pick(Number(v), month)}>
        <SelectTrigger aria-label={label("년도")} className={TITLE_SELECT}>
          <SelectValue />
        </SelectTrigger>
        {/* 목록은 단추의 아래로 연다 (popper): 고른 것을 단추에 겹쳐 여는 처음 방식은 화면 위쪽에 있는 이 줄에서 목록의 위쪽이 잘린다 */}
        <SelectContent position="popper" align="center">
          <SelectGroup>
            {yearChoices(year).map((y) => (
              <SelectItem key={y} value={String(y)}>
                {y}년
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {/* 월: 누르면 그 해의 열두 달 */}
      <Select value={String(month)} onValueChange={(v) => pick(year, Number(v))}>
        <SelectTrigger aria-label={label("월")} className={TITLE_SELECT}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="center">
          <SelectGroup>
            {MONTHS.map((m) => (
              <SelectItem key={m} value={String(m)}>
                {m}월
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}

/** 통계의 처음 기간: 이번 달까지 열두 달 */
function defaultPeriod(): { from: string; to: string } {
  const to = currentYearMonth();
  return { from: shiftMonth(to, -(LEDGER_TREND_MONTHS_DEFAULT - 1)), to };
}
/** 두 달 사이의 달의 수 (두 달 모두 넣어서) */
function monthSpan(from: string, to: string): number {
  const [fy, fm] = from.split("-").map(Number) as [number, number];
  const [ty, tm] = to.split("-").map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm) + 1;
}

/**
 * 통계의 기간 고르기 (2026-11-25, 사용자가 정함: 통계는 달 하나가 아니라 기간으로 본다. 처음에는 이번 달까지 열두 달).
 * 달 고르기의 자리(화면 가운데)에 시작 달 ~ 끝 달을 둔다. 달마다 년 · 월의 드롭다운 한 쌍이다 (달 고르기와 같은 것).
 * 한쪽을 다른 쪽 너머로 옮기면 다른 쪽이 따라오고, 60달을 넘으면 다른 쪽을 당겨 60달로 맞춘다.
 * 처음 기간이 아닐 때는 그리로 돌아가는 단추가 옆(휴대폰에서는 아래)에 나온다.
 * 양옆의 화살표는 기간의 길이를 그대로 둔 채 한 달씩 앞 · 뒤로 옮긴다 (2026-11-25, 사용자가 정함)
 */
function PeriodNav({
  from,
  to,
  onChange,
}: {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
}) {
  const initial = defaultPeriod();
  const isDefault = from === initial.from && to === initial.to;
  const setFrom = (next: string) => {
    let end = next > to ? next : to;
    if (monthSpan(next, end) > LEDGER_TREND_MONTHS_MAX) end = shiftMonth(next, LEDGER_TREND_MONTHS_MAX - 1);
    onChange(next, end);
  };
  const setTo = (next: string) => {
    let start = next < from ? next : from;
    if (monthSpan(start, next) > LEDGER_TREND_MONTHS_MAX)
      start = shiftMonth(next, -(LEDGER_TREND_MONTHS_MAX - 1));
    onChange(start, next);
  };
  /** 기간을 통째로 옮긴다 (길이는 그대로) */
  const shift = (delta: number) => onChange(shiftMonth(from, delta), shiftMonth(to, delta));
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-y-2">
      <div className="col-start-2 flex items-center">
        <Button
          variant="ghost"
          size="icon"
          aria-label="기간을 한 달 앞으로"
          title="한 달 앞으로 (기간의 길이는 그대로)"
          onClick={() => shift(-1)}
        >
          <ChevronLeft />
        </Button>
        <h2 className="sr-only">
          기간: {monthLabel(from)}부터 {monthLabel(to)}까지
        </h2>
        <YearMonthSelect name="시작" value={from} onChange={setFrom} />
        <span aria-hidden="true" className="text-muted-foreground px-0.5 text-lg">
          ~
        </span>
        <YearMonthSelect name="끝" value={to} onChange={setTo} />
        <Button
          variant="ghost"
          size="icon"
          aria-label="기간을 한 달 뒤로"
          title="한 달 뒤로 (기간의 길이는 그대로)"
          onClick={() => shift(1)}
        >
          <ChevronRight />
        </Button>
      </div>
      {!isDefault && (
        <Button
          variant="outline"
          size="sm"
          // 휴대폰에서는 옆에 놓을 자리가 없다: 아랫줄의 가운데에 둔다
          className="justify-self-start max-sm:col-span-3 max-sm:col-start-1 max-sm:justify-self-center sm:ml-2"
          onClick={() => onChange(initial.from, initial.to)}
        >
          지난 {LEDGER_TREND_MONTHS_DEFAULT}개월
        </Button>
      )}
    </div>
  );
}

function MonthNav({ yearMonth, onChange }: { yearMonth: string; onChange: (ym: string) => void }) {
  const isCurrent = yearMonth === currentYearMonth();
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center">
      <div className="col-start-2 flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon"
          aria-label="이전 달"
          onClick={() => onChange(shiftMonth(yearMonth, -1))}
        >
          <ChevronLeft />
        </Button>
        {/* 화면을 읽어 주는 도구에는 전처럼 제목으로 알린다 */}
        <h2 className="sr-only">{monthLabel(yearMonth)}</h2>
        <YearMonthSelect value={yearMonth} onChange={onChange} />
        <Button
          variant="ghost"
          size="icon"
          aria-label="다음 달"
          onClick={() => onChange(shiftMonth(yearMonth, 1))}
        >
          <ChevronRight />
        </Button>
      </div>
      {!isCurrent && (
        <Button
          variant="outline"
          size="sm"
          className="ml-2 justify-self-start"
          onClick={() => onChange(currentYearMonth())}
        >
          이번 달
        </Button>
      )}
    </div>
  );
}

/**
 * 표를 나타내는 동그란 표시 (예제의 Avatar 자리): 표의 아이콘(이름에 어울리는 이모지. AI 가 고른다),
 * 아직 없으면 이름의 첫 글자
 */
function TableMark({ table, className }: { table: LedgerTable; className?: string }) {
  return (
    <Avatar className={className}>
      <AvatarFallback className={cn("font-medium", table.icon ? "text-[0.9em]" : "text-xs")}>
        {table.icon ?? Array.from(table.name.trim())[0] ?? "표"}
      </AvatarFallback>
    </Avatar>
  );
}

/** 표의 줄 수와 합: "7줄 · 573,000원" ('구분' 열이 있는 표는 수입에서 지출을 뺀 것) */
function tableSummary(table: LedgerTable): string {
  const { totals } = summarizeLedger([table]);
  const total = table.columns.includes("kind") ? totals.balance : totals[table.defaultKind];
  return `${table.rows.length}줄 · ${won(total)}`;
}

/**
 * 휴대폰에서 볼 표를 고르는 드롭다운. shadcn 의 DropdownMenu 다
 * (ReUI 의 dropdown-menu 예제 "User profile dropdown menu", c-dropdown-menu-9 의 구성:
 *  단추에는 동그란 표시와 이름과 화살표, 메뉴의 머리에는 큰 표시와 이름과 덧붙이는 말, 그 아래에 고를 것들)
 */
function TablePicker({
  tables,
  active,
  onActivate,
  label,
  className,
}: {
  tables: LedgerTable[];
  active: LedgerTable;
  onActivate: (id: string) => void;
  label?: (table: LedgerTable) => string | undefined;
  className?: string;
}) {
  const who = label?.(active);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* 휴대폰에서만 쓴다: 화면의 너비를 채운다 */}
        <Button
          variant="outline"
          className={cn("w-full", className)}
          aria-label={`표 고르기: ${active.name}`}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <TableMark table={active} className="size-5" />
            <span className="truncate text-sm font-medium">{active.name}</span>
          </div>
          <ChevronDown className="ml-auto size-4 opacity-60" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      {/* 메뉴도 단추와 같은 너비로 연다 */}
      <DropdownMenuContent
        className="w-(--radix-dropdown-menu-trigger-width)"
        align="start"
        sideOffset={8}
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex items-center gap-2 py-2">
            <TableMark table={active} className="size-8" />
            <div className="flex min-w-0 flex-col">
              <span className="text-foreground truncate text-sm font-medium">{active.name}</span>
              <span className="text-muted-foreground truncate text-xs font-normal">
                {who ? `${who} · ` : ""}
                {tableSummary(active)}
              </span>
            </div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup value={active.id} onValueChange={onActivate}>
            {tables.map((t) => {
              const owner = label?.(t);
              return (
                <DropdownMenuRadioItem key={t.id} value={t.id} className="min-h-9">
                  <TableMark table={t} className="size-5" />
                  <span className="truncate">{t.name}</span>
                  {owner && <span className="text-muted-foreground shrink-0 text-xs">{owner}</span>}
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * 표를 하나씩 본다: 드롭다운에서 표를 고르면 그 표만 보인다 (어느 화면에서나. 2026-11-24 부터 태블릿·PC 도 그렇다).
 *  휴대폰: 위에 단추들(표 만들기 등), 그 아래에 화면의 너비를 채우는 드롭다운
 *  태블릿·PC: 왼쪽에 드롭다운, 그 옆에 단추들
 * 고르지 않은 표도 그려 두고 가리기만 한다: 적던 것(아직 저장하지 않은 줄)이 표를 바꿔도 남는다
 */
function TableBoard({
  tables,
  activeId,
  onActivate,
  label,
  extra,
  render,
}: {
  tables: LedgerTable[];
  /** 보여 줄 표. 없거나 목록에 없으면 첫 표 */
  activeId: string | null;
  onActivate: (id: string) => void;
  /** 표 이름에 덧붙일 말 (통합 가계부: 적은 사람) */
  label?: (table: LedgerTable) => string | undefined;
  /** 표를 고르는 드롭다운의 곁에 놓을 것 (표 만들기 등의 단추) */
  extra?: ReactNode;
  render: (table: LedgerTable) => ReactNode;
}) {
  const active = tables.find((t) => t.id === activeId) ?? tables[0];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
        {extra && <div className="flex flex-wrap gap-2 md:order-2">{extra}</div>}
        {active && (
          <TablePicker
            tables={tables}
            active={active}
            onActivate={onActivate}
            label={label}
            className="md:order-1 md:w-64"
          />
        )}
      </div>
      {tables.map((t) => (
        <div key={t.id} className="min-w-0" hidden={t.id !== active?.id}>
          {render(t)}
        </div>
      ))}
    </div>
  );
}

const NO_TABLES: LedgerTable[] = [];

/** 서버가 준 자동 완성 값 뒤에, 이 달의 표에 적혀 있지만 거기에 없는 값을 붙인다 */
function mergeAutocomplete(
  past: LedgerAutocomplete | undefined,
  tables: LedgerTable[],
): LedgerAutocomplete {
  const merge = (key: "name" | "memo") => {
    const known = past?.[key] ?? [];
    const seen = new Set(known);
    const fresh: string[] = [];
    for (const t of tables)
      for (const r of t.rows) {
        const v = r[key].trim();
        if (v && !seen.has(v)) {
          seen.add(v);
          fresh.push(v);
        }
      }
    return [...known, ...fresh];
  };
  return {
    name: merge("name"),
    memo: merge("memo"),
    // 결제수단: 설정에 등록한 것과 전에 적었던 것 (서버가 준 순서 그대로)
    method: past?.method ?? [],
    defaults: past?.defaults ?? [],
  };
}

/**
 * 이름(소문자) → 그 이름으로 고른 구분과 분류. 서버가 준 것(지난 달들과 다른 표) 위에,
 * 이 달의 표에 방금 적은 것을 덮어쓴다 (나중에 고친 줄일수록 뒤에 덮어써서 가장 최근 것이 남는다)
 */
function nameDefaults(
  past: LedgerNameDefault[],
  tables: LedgerTable[],
): Map<string, LedgerNameDefault> {
  const map = new Map(past.map((d) => [d.name.toLowerCase(), d]));
  const recent = tables
    .flatMap((t) => {
      const hasKind = t.columns.includes("kind");
      const hasCategory = t.columns.includes("category");
      return t.rows.map((r) => ({
        name: r.name.trim(),
        kind: hasKind ? r.kind : null,
        fallback: t.defaultKind,
        categoryId: hasCategory ? r.categoryId : null,
        at: r.updatedAt,
      }));
    })
    .filter((r) => r.name && (r.kind !== null || r.categoryId !== null))
    .sort((a, b) => a.at.localeCompare(b.at));
  for (const r of recent) {
    const key = r.name.toLowerCase();
    const had = map.get(key);
    map.set(key, {
      name: r.name,
      kind: r.kind ?? r.fallback,
      // 구분만 고른 줄은 앞서 알던 분류를 지우지 않는다
      categoryId: r.categoryId ?? had?.categoryId ?? null,
    });
  }
  return map;
}

/** 알림을 보낸 때: "11월 25일 오후 3:02" */
const sentAt = (iso: string) =>
  new Date(iso).toLocaleString("ko-KR", {
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/** 내 가계부의 한 달: 합, 표들, 정산 완료 알림 */
function MyLedger({ yearMonth, categories }: { yearMonth: string; categories: LedgerCategory[] }) {
  const qc = useQueryClient();
  const [target, setTarget] = useState<TableTarget | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [confirmSettle, setConfirmSettle] = useState(false);
  /** 병합하려는 표 (병합 창이 열려 있다) */
  const [merging, setMerging] = useState<LedgerTable | null>(null);
  const [importing, setImporting] = useState(false);
  const [advising, setAdvising] = useState(false);
  /** 방금 한 일을 알리는 말 (Excel 에서 가져온 수, AI 가 채운 수) */
  const [notice, setNotice] = useState<string | null>(null);
  const q = useQuery({ queryKey: monthKey(yearMonth), queryFn: () => api.ledger.month(yearMonth) });
  // 내 대출들: 줄의 분류를 '원리금'으로 고르면 여기서 골라 금액을 채운다
  const loans = useQuery({ queryKey: LOANS_KEY, queryFn: api.ledger.loans });
  // AI 가 켜져 있을 때만 AI 단추(분류 자동 채우기, 조언)를 둔다
  const ai = useAiStatus(5 * 60_000);
  // 이름·내용 칸의 자동 완성: 서버가 준 "전에 적은 값"(다른 표·지난 달 포함)에, 이 달에 방금 적은 값을 더한다.
  // 줄을 저장할 때마다 다시 받지 않도록 가계부의 다른 조회와 열쇠를 달리한다
  const past = useQuery({
    queryKey: ["ledger-autocomplete"],
    queryFn: api.ledger.autocomplete,
    staleTime: 10 * 60_000,
  });
  const tables = q.data?.tables ?? NO_TABLES;
  const autocomplete = useMemo(() => mergeAutocomplete(past.data, tables), [past.data, tables]);
  // 이름을 적으면 구분·분류를 채우는 데 쓴다
  const defaults = useMemo(
    () => nameDefaults(past.data?.defaults ?? [], tables),
    [past.data, tables],
  );
  /** AI 가 이 달의 비어 있는 분류를 채운다 (구분은 건드리지 않는다) */
  const classify = useMutation({
    mutationFn: () => api.ledger.classify(yearMonth),
    onSuccess: (res) => {
      qc.setQueryData(monthKey(yearMonth), res.month);
      setNotice(
        res.candidates === 0
          ? "채울 줄이 없습니다. 분류가 비어 있고 사용내역이나 설명을 적은 줄을 채웁니다."
          : `${res.candidates}줄 가운데 ${res.filled}줄의 분류를 채웠습니다.` +
              (res.left > 0 ? ` 남은 ${res.left}줄은 다시 눌러 채우세요.` : "") +
              (res.filled < res.candidates - res.left ? " 알 수 없는 줄은 비워 두었습니다." : ""),
      );
    },
  });
  // 합계는 지금 적고 있는(아직 저장되지 않은) 값까지 넣어 계산한다 → 글자를 치는 즉시 바뀐다
  const liveTables = useLiveTables(tables);
  const importPrevious = useMutation({
    mutationFn: () => api.ledger.importPrevious(yearMonth),
    onSuccess: (view) => qc.setQueryData(monthKey(yearMonth), view),
  });

  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorText error={q.error} />;
  const month = q.data;
  const { totals, byCategory } = summarizeLedger(liveTables);
  const aiOn = ai.data?.enabled ?? false;
  /** 표 만들기 단추가 있는 줄의 단추들: 표 만들기, Excel 에서 가져오기, AI */
  const tools = (
    <>
      <Button
        variant="outline"
        size="sm"
        className="shrink-0"
        onClick={() => setTarget({ mode: "new" })}
      >
        <Plus />표 만들기
      </Button>
      <Button variant="outline" size="sm" className="shrink-0" onClick={() => setImporting(true)}>
        <FileSpreadsheet />
        Excel 에서 가져오기
      </Button>
      {aiOn && (
        // AI 기능을 모은 메뉴 (shadcn 의 DropdownMenu)
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="shrink-0" disabled={classify.isPending}>
              {classify.isPending ? <Spinner /> : <Sparkles />}
              AI
              <ChevronDown className="opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-60">
            <DropdownMenuItem
              onSelect={() => {
                setNotice(null);
                classify.mutate();
              }}
            >
              <Tags />
              분류 자동 채우기
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setAdvising(true)}>
              <Lightbulb />
              가계부 조언하기
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );

  return (
    <>
      <Summary
        totals={totals}
        balanceLabel="남은 돈"
        byCategory={byCategory}
        categories={categories}
      />

      {month.tables.length === 0 ? (
        <Empty title={`${monthLabel(yearMonth)}에 표가 없습니다`}>
          <p className="max-w-sm text-sm">
            표를 만들어 수입과 지출을 엑셀처럼 적습니다. 표마다 쓸 열과 공개 범위를 정할 수
            있습니다.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={() => setTarget({ mode: "new" })}>
              <Plus />표 만들기
            </Button>
            <Button variant="outline" onClick={() => setImporting(true)}>
              <FileSpreadsheet />
              Excel 에서 가져오기
            </Button>
            {month.canImportPrevious && (
              <Button
                variant="outline"
                disabled={importPrevious.isPending}
                onClick={() => importPrevious.mutate()}
              >
                {importPrevious.isPending ? <Loader2 className="animate-spin" /> : <CopyPlus />}
                지난달 표 가져오기
              </Button>
            )}
          </div>
          {importPrevious.error && <ErrorText error={importPrevious.error} />}
        </Empty>
      ) : (
        <>
          {classify.isPending && (
            <p role="status" className="text-muted-foreground flex items-center gap-2 text-sm">
              <Spinner />
              AI 가 분류를 채우는 중입니다. 1분쯤 걸릴 수 있습니다.
            </p>
          )}
          {classify.error && <ErrorText error={classify.error} />}
          {notice && (
            <Alert variant="success" role="status">
              <CircleCheck />
              <AlertDescription>{notice}</AlertDescription>
              <AlertAction>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="알림 닫기"
                  onClick={() => setNotice(null)}
                >
                  <X />
                </Button>
              </AlertAction>
            </Alert>
          )}
          <TableBoard
            tables={month.tables}
            activeId={activeId}
            onActivate={setActiveId}
            extra={tools}
            render={(t) => (
              <TableCard
                table={t}
                categories={categories}
                loans={loans.data}
                autocomplete={autocomplete}
                defaults={defaults}
                onEdit={(table) => setTarget({ mode: "edit", table })}
                // 합칠 다른 표가 있을 때만 병합 단추를 둔다
                onMerge={month.tables.length > 1 ? setMerging : undefined}
              />
            )}
          />

          {/* 정산을 마쳤으면 가족에게 알린다 (2026-11-25, 사용자가 정함: 월 마감을 없애고 이 단추를 둔다). 달은 잠기지 않는다 */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button variant="outline" onClick={() => setConfirmSettle(true)}>
              <Send />
              정산 완료 알림 보내기
            </Button>
            {month.settledAt && (
              <span className="text-muted-foreground text-sm">
                {sentAt(month.settledAt)}에 보냄
              </span>
            )}
          </div>
        </>
      )}

      {confirmSettle && (
        <ConfirmDialog
          title="정산 완료 알림을 보낼까요?"
          description={
            <span className="break-keep">
              {monthLabel(yearMonth)} 가계부의 정산을 마쳤다고 가족 대화방에 알립니다.
            </span>
          }
          action="보내기"
          destructive={false}
          onConfirm={async () => {
            qc.setQueryData(monthKey(yearMonth), await api.ledger.settleMonth(yearMonth));
            toast.success("정산 완료 알림을 보냈습니다");
          }}
          onClose={() => setConfirmSettle(false)}
        />
      )}

      {merging && (
        <MergeDialog
          table={merging}
          tables={month.tables}
          onClose={() => setMerging(null)}
          // 줄을 받은 표를 보여 준다
          onMerged={setActiveId}
        />
      )}
      <TableDialog
        target={target}
        yearMonth={yearMonth}
        onClose={() => setTarget(null)}
        // 휴대폰에서는 방금 만든 표를 바로 보여 준다
        onCreated={(table) => setActiveId(table.id)}
      />
      <ImportDialog
        open={importing}
        yearMonth={yearMonth}
        categories={categories}
        onClose={() => setImporting(false)}
        onImported={(res) => {
          setImporting(false);
          const before = new Set(tables.map((t) => t.id));
          qc.setQueryData(monthKey(yearMonth), res.month);
          // 새 분류가 생겼으면 분류 목록을 다시 받는다
          if (res.categories > 0) void qc.invalidateQueries({ queryKey: ["ledger", "categories"] });
          // 휴대폰에서는 가져온 첫 표를 바로 보여 준다
          const first = res.month.tables.find((t) => !before.has(t.id));
          if (first) setActiveId(first.id);
          setNotice(
            `Excel 에서 표 ${res.tables}개, ${res.rows}줄을 가져왔습니다.` +
              (res.categories > 0 ? ` 분류 ${res.categories}개를 새로 만들었습니다.` : ""),
          );
        }}
      />
      <AdviceDialog open={advising} yearMonth={yearMonth} onClose={() => setAdvising(false)} />
    </>
  );
}

/** 통합 가계부의 한 달: 가족이 공개한 표의 합, 구성원별 합과 정산 완료 여부, 표들 */
function FamilyLedger({
  yearMonth,
  categories,
}: {
  yearMonth: string;
  categories: LedgerCategory[];
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["ledger", "family", yearMonth],
    queryFn: () => api.ledger.family(yearMonth),
  });
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorText error={q.error} />;
  const family = q.data;
  const ownerNames = new Map(family.members.map((m) => [m.userId, m.name]));

  return (
    <>
      <Summary
        totals={family.totals}
        balanceLabel="남은 돈 (가족이 공개한 표)"
        byCategory={family.byCategory}
        categories={categories}
        incomeToo
      />

      <section className="flex flex-col gap-3">
        <h2 className="text-muted-foreground text-sm font-medium">구성원</h2>
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {family.members.map((m) => (
            <li key={m.userId}>
              <Panel className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 truncate font-medium">{m.name}</span>
                  {/* 그 달의 정산 완료 알림을 보낸 구성원 */}
                  <Badge variant={m.settledAt ? "primary-light" : "outline"}>
                    {m.settledAt ? "정산 완료" : "작성 중"}
                  </Badge>
                </div>
                <p className="text-muted-foreground text-sm">
                  수입 {won(m.income)} · 지출 {won(m.expense)}
                </p>
              </Panel>
            </li>
          ))}
        </ul>
      </section>

      {family.tables.length === 0 ? (
        <Empty title={`${monthLabel(yearMonth)}에 공개한 표가 없습니다`}>
          <p className="max-w-sm text-sm">내 가계부에서 표를 "가족 공개"로 두면 여기에 모입니다.</p>
        </Empty>
      ) : (
        <>
          <TableBoard
            tables={family.tables}
            activeId={activeId}
            onActivate={setActiveId}
            label={(t) => ownerNames.get(t.ownerId)}
            render={(t) => (
              <TableCard
                table={t}
                categories={categories}
                readOnly
                ownerName={ownerNames.get(t.ownerId) ?? ""}
              />
            )}
          />
        </>
      )}
    </>
  );
}

/**
 * 통계 (2026-11-25, 사용자가 정함: 통합 가계부 옆에 통계 메뉴를 두고, 통합 가계부에 있던 추이 차트를 이리로 옮긴다.
 * 같은 날 다시 정함: 가계부의 달이 아니라 고른 기간으로 본다).
 * 분류별 월별 추이: 분류를 고르면 고른 기간의 지출을 달마다 본다 (가족이 공개한 표)
 */
function LedgerStats({
  from,
  to,
  categories,
}: {
  from: string;
  to: string;
  categories: LedgerCategory[];
}) {
  const trend = useQuery({
    // 가족이 가계부를 고치면("ledger" 아래를 다시 받는다) 함께 새로 받는다
    queryKey: ["ledger", "family", "trend", from, to],
    queryFn: () => api.ledger.familyTrend(from, to),
    // 기간을 바꾸는 동안 앞의 차트를 그대로 둔다 (차트가 사라졌다 나타나지 않게)
    placeholderData: (previous) => previous,
  });
  if (trend.isPending) return <Skeleton className="h-80 w-full rounded-xl" />;
  if (trend.isError) return <ErrorText error={trend.error} />;
  if (!trend.data.total.some((v) => v > 0))
    return (
      <Empty title="이 기간에 공개한 지출이 없습니다">
        <p className="max-w-sm text-sm">내 가계부에서 표를 "가족 공개"로 두면 여기에 모입니다.</p>
      </Empty>
    );
  return (
    <Suspense fallback={<Skeleton className="h-80 w-full rounded-xl" />}>
      <TrendChart trend={trend.data} categories={categories} />
    </Suspense>
  );
}

/**
 * 가계부: 보는 달(?m=2026-11)과 보기(?view=family, ?view=stats, ?view=loans, ?view=assets)는 주소에 둔다
 * → 새로 고쳐도, 뒤로 가도 그대로다.
 * 대출과 자산 (2026-11-26, 사용자가 정함: 가계부 메뉴에 대출 메뉴와 자산 메뉴를 더한다)은 달과 무관하다: 달 고르기를 두지 않는다.
 * 보기는 왼쪽 메뉴의 '재무' 아래에서 고른다 (같은 날 사용자가 정함: 보기 탭을 없앤다). 왼쪽 메뉴가 없는 휴대폰에서만 화면 위에 보기 고르개를 둔다.
 * 제목은 지금 보기의 이름이다
 */
export function LedgerPage() {
  const [params, setParams] = useSearchParams();
  const m = params.get("m");
  const yearMonth = isYearMonth(m) ? m : currentYearMonth();
  const wanted = params.get("view");
  // 자산은 관리자에게만 (2026-11-26, 사용자가 정함). 구성원이 ?view=assets 로 오면 내 가계부를 보인다
  const admin = useIsAdmin();
  const views = admin ? VIEWS : VIEWS.filter((v) => v !== "assets");
  const view: View = views.find((v) => v === wanted) ?? "mine";
  // 통계의 기간 (?from=2025-12&to=2026-11). 적혀 있지 않거나 어긋나면 처음 기간(이번 달까지 열두 달)
  const period = (() => {
    const from = params.get("from");
    const to = params.get("to");
    if (isYearMonth(from) && isYearMonth(to) && from <= to && monthSpan(from, to) <= LEDGER_TREND_MONTHS_MAX)
      return { from, to };
    return defaultPeriod();
  })();
  const categories = useQuery({
    queryKey: ["ledger", "categories"],
    queryFn: api.ledger.categories,
  });

  function update(next: { yearMonth?: string; view?: View }) {
    const p = new URLSearchParams(params);
    const ym = next.yearMonth ?? yearMonth;
    const v = next.view ?? view;
    if (ym === currentYearMonth()) p.delete("m");
    else p.set("m", ym);
    if (v === "mine") p.delete("view");
    else p.set("view", v);
    setParams(p, { replace: true });
  }
  /** 통계의 기간을 바꾼다. 처음 기간이면 주소에 적지 않는다 */
  function setPeriod(from: string, to: string) {
    const p = new URLSearchParams(params);
    const initial = defaultPeriod();
    if (from === initial.from && to === initial.to) {
      p.delete("from");
      p.delete("to");
    } else {
      p.set("from", from);
      p.set("to", to);
    }
    setParams(p, { replace: true });
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        {/* 넓은 화면에서는 제목 · 보기 · 설정이 한 줄. 자리가 모자라면 아래로 넘긴다 (메뉴를 감추지 않은 타블렛) */}
        <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center md:gap-x-4 md:gap-y-3">
          <div className="flex items-center justify-between gap-2 md:order-last md:ml-auto">
            <h1 className="text-2xl font-semibold tracking-tight md:hidden">{VIEW_LABELS[view]}</h1>
            <Button asChild variant="ghost" size="sm">
              <Link to="/ledger/settings" title="가계부 설정">
                <Settings />
                {/* 자리가 좁은 폭에서는 아이콘만 보인다 */}
                <span className="md:max-lg:sr-only">가계부 설정</span>
              </Link>
            </Button>
          </div>
          <h1 className="hidden shrink-0 text-2xl font-semibold tracking-tight whitespace-nowrap md:block">
            {VIEW_LABELS[view]}
          </h1>
          {/* 휴대폰에만: 넓은 화면에서는 왼쪽 메뉴의 '재무' 아래에서 고른다 */}
          <Segmented
            label="보기"
            // 다섯이 한 줄에 놓이게: 너비를 같게 나누지 않고 이름의 길이를 따른다 (휴대폰에서 '통합 가계부'가 잘리지 않게)
            fit
            className="md:hidden"
            value={view}
            onChange={(v) => update({ view: v })}
            options={views.map((v) => ({
              value: v,
              label: VIEW_LABELS[v],
            }))}
          />
        </div>
        {/* 달 고르기는 제 줄에, 화면 가운데에. 통계에서는 그 자리에 기간 고르기가 온다 (통계는 달 하나가 아니라 기간으로 본다) */}
        {view === "stats" ? (
          <PeriodNav from={period.from} to={period.to} onChange={setPeriod} />
        ) : view === "loans" || view === "assets" ? null : (
          <MonthNav yearMonth={yearMonth} onChange={(ym) => update({ yearMonth: ym })} />
        )}
      </div>
      {view === "loans" ? (
        <Suspense fallback={<Loading />}>
          <LoansView />
        </Suspense>
      ) : view === "assets" ? (
        <Suspense fallback={<Loading />}>
          <AssetsView />
        </Suspense>
      ) : categories.isPending ? (
        <Loading />
      ) : categories.isError ? (
        <ErrorText error={categories.error} />
      ) : view === "mine" ? (
        // 달을 옮기면 열려 있던 확인·대화상자 상태를 버린다
        <MyLedger key={yearMonth} yearMonth={yearMonth} categories={categories.data} />
      ) : view === "family" ? (
        <FamilyLedger key={yearMonth} yearMonth={yearMonth} categories={categories.data} />
      ) : (
        <LedgerStats from={period.from} to={period.to} categories={categories.data} />
      )}
    </div>
  );
}
