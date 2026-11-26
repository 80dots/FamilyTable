import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Info, Loader2, Plus, Settings2, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import {
  LOAN_METHOD_LABELS,
  LOAN_METHODS,
  LOAN_MONTHS_MAX,
  LOAN_NAME_MAX,
  LOAN_PREPAYMENTS_MAX,
  LOAN_RATE_MAX,
  loanInstallmentMonth,
  loanPaidBy,
  loanStatus,
  loanYears,
  type LedgerLoan,
  type LoanInstallment,
  type LoanMethod,
  type LoanPayment,
  type LoanStatus,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { currentYearMonth, dotDay, shortDay, todayString, won } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Segmented } from "@/components/Segmented";
import { ErrorState, ListSkeleton } from "@/components/States";
import { Badge } from "@/components/reui/badge";
import { DateField } from "@/components/DayPicker";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LOANS_KEY } from "./LoanPick";
import { WonInput } from "./WonInput";

// 차트(recharts)는 크다: 대출 카드를 그릴 때에야 받는다
const LoanChart = lazy(() => import("./LoanChart"));

/** 실제 납부액과 다를 수 있는 까닭 (앱은 연 이율 ÷ 12 를 달마다 쓰고 이자를 원 단위로 반올림한다: shared 의 loanSchedule) */
const PAYMENT_GAPS: { title: string; body: string }[] = [
  {
    title: "날수로 셈하는 이자",
    body: "많은 은행이 이자를 '남은 원금 × 연 이율 × 그달의 날수 ÷ 365' 로 셈합니다. 31일인 달은 조금 많고, 2월은 조금 적습니다.",
  },
  {
    title: "첫 회차",
    body: "대출을 받은 날부터 첫 납입일까지가 꼭 한 달이 아니면, 그 날수만큼 이자가 붙거나 줄어듭니다.",
  },
  {
    title: "납입일이 휴일",
    body: "주말 · 공휴일이면 다음 영업일에 빠져나가고, 늦어진 날수만큼 이자가 달라질 수 있습니다.",
  },
  {
    title: "끝수 처리",
    body: "은행마다 원 단위 · 10원 단위로 버리거나 올립니다. 그 차이는 보통 마지막 회차에서 맞춥니다.",
  },
  {
    title: "변동금리",
    body: "금리가 바뀐 달부터 원리금을 다시 셈합니다. 대출 속성의 이율을 바뀐 금리로 고치면 앱도 따라갑니다.",
  },
  {
    title: "중도상환 뒤의 다시 셈",
    body: "앱은 만기를 그대로 두고 월 납입액을 줄입니다. 은행이 만기를 당기는 방식이면 월 납입액은 그대로입니다.",
  },
  {
    title: "거치기간",
    body: "이자만 내는 기간이 있었다면, 그 뒤의 원리금은 남은 기간으로 다시 셈한 값이라 앱과 다릅니다.",
  },
  {
    title: "함께 빠져나가는 돈",
    body: "보증료 · 보험료 · 연체이자 따위가 같은 계좌에서 함께 빠져나가면 납부액이 더 커 보입니다.",
  },
];

/**
 * 월 원리금이 실제 납부액과 조금 다를 수 있다는 안내 (2026-11-26, 사용자가 정함: 실제 납부 금액과 오차가 있을 수 있다는 것을
 * 명시하고, 가능한 시나리오를 부연 설명한다). 글로 적힌 단추를 누르면(휴대폰은 탭) 까닭들이 shadcn 의 Popover 로 뜬다
 */
function PaymentGapNote({ label = "실제 납부액과 다를 수 있어요" }: { label?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1 text-left text-xs break-keep underline decoration-dotted underline-offset-2"
        >
          <Info className="size-3.5" aria-hidden="true" />
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[70vh] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto p-4">
        <PopoverHeader>
          <PopoverTitle>실제 납부액과 다를 수 있는 까닭</PopoverTitle>
          <PopoverDescription className="text-xs break-keep">
            앱은 연 이율 ÷ 12 를 달마다 같은 이율로 쓰고, 이자를 원 단위로 반올림해 셈합니다. 은행의 셈과는 보통 몇 원에서
            몇천 원쯤 다릅니다.
          </PopoverDescription>
        </PopoverHeader>
        <ul className="flex flex-col gap-2.5 text-xs">
          {PAYMENT_GAPS.map((g) => (
            <li key={g.title} className="flex flex-col gap-0.5 break-keep">
              <span className="font-medium">{g.title}</span>
              <span className="text-muted-foreground">{g.body}</span>
            </li>
          ))}
        </ul>
        <p className="text-muted-foreground border-t pt-2.5 text-xs break-keep">
          정확한 금액은 은행의 상환 예정표나 납입 내역을 보세요.
        </p>
      </PopoverContent>
    </Popover>
  );
}

/** "360개월" 을 "30년" 으로, "18개월" 은 "1년 6개월" 로 */
function termLabel(months: number): string {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (years === 0) return `${rest}개월`;
  return rest === 0 ? `${years}년` : `${years}년 ${rest}개월`;
}

/** "2026-11" → "26.11" */
function shortMonth(yearMonth: string): string {
  return `${yearMonth.slice(2, 4)}.${Number(yearMonth.slice(5))}`;
}

/** 대출 목록을 고친 것으로 바꿔 둔다 (다시 받기를 기다리지 않고 화면에 보이게) */
function useLoanCache() {
  const qc = useQueryClient();
  return {
    put: (loan: LedgerLoan) =>
      qc.setQueryData<LedgerLoan[]>(LOANS_KEY, (list) =>
        list?.some((l) => l.id === loan.id)
          ? list.map((l) => (l.id === loan.id ? loan : l))
          : [...(list ?? []), loan],
      ),
    remove: (id: string) =>
      qc.setQueryData<LedgerLoan[]>(LOANS_KEY, (list) => list?.filter((l) => l.id !== id)),
  };
}

// ---------------------------------------------------------------------------------------------
// 대출을 더하거나 조건을 고치는 창
// ---------------------------------------------------------------------------------------------

type TermUnit = "year" | "month";

/**
 * 대출 추가 / 대출 속성. 원금 · 이율 · 상환기간 · 상환방식과 납입 내역을 적기 전에 마친 회차를 적는다.
 * 창은 shadcn 의 Dialog, 칸은 Field 와 Input · InputGroup(단위를 붙인 칸) · Select 다.
 * ReUI 에는 대출 조건을 적는 예제가 없어, 표 속성 창과 같은 구성으로 두었다
 */
function LoanDialog({ loan, onClose }: { loan: LedgerLoan | null; onClose: () => void }) {
  const cache = useLoanCache();
  const [name, setName] = useState(loan?.name ?? "");
  const [principal, setPrincipal] = useState<number | null>(loan?.principal ?? null);
  const [rate, setRate] = useState(loan ? String(loan.rate) : "");
  // 열두 달로 나누어 떨어지면 년으로, 아니면 개월로 보여 준다
  const inYears = !loan || loan.months % 12 === 0;
  const [unit, setUnit] = useState<TermUnit>(inYears ? "year" : "month");
  const [term, setTerm] = useState(loan ? String(inYears ? loan.months / 12 : loan.months) : "");
  const [method, setMethod] = useState<LoanMethod>(loan?.method ?? "equal_payment");
  const [paid, setPaid] = useState(loan ? String(loan.paidBefore) : "0");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const rateValue = rate.trim() === "" ? NaN : Number(rate);
  const months = (Number(term) || 0) * (unit === "year" ? 12 : 1);
  const paidValue = paid.trim() === "" ? 0 : Number(paid);
  const problem = !name.trim()
    ? "이름을 적으세요"
    : !principal
      ? "원금을 적으세요"
      : !(rateValue >= 0 && rateValue <= LOAN_RATE_MAX)
        ? `이율은 0 ~ ${LOAN_RATE_MAX}% 로 적으세요`
        : !(Number.isInteger(months) && months >= 1 && months <= LOAN_MONTHS_MAX)
          ? `상환기간은 ${LOAN_MONTHS_MAX / 12}년(${LOAN_MONTHS_MAX}개월)까지 적을 수 있습니다`
          : !(Number.isInteger(paidValue) && paidValue >= 0 && paidValue <= months)
            ? "기록 전 납입 회차는 상환기간을 넘을 수 없습니다"
            : null;

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        principal: principal!,
        rate: rateValue,
        months,
        method,
        paidBefore: paidValue,
      };
      return loan ? api.ledger.updateLoan(loan.id, body) : api.ledger.createLoan(body);
    },
    onSuccess: (saved) => {
      cache.put(saved);
      onClose();
    },
  });
  const busy = save.isPending;
  /** 처음 저장하려 하기 전에는 빈칸을 탓하지 않는다 */
  const [tried, setTried] = useState(false);

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!problem) save.mutate();
  }

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{loan ? "대출 속성" : "대출 추가"}</DialogTitle>
            <DialogDescription className="sr-only">
              대출의 원금, 이율, 상환기간, 상환방식과 납입 내역을 적기 전에 마친 회차를 적습니다.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} className="flex flex-col gap-4">
            <FieldGroup className="gap-4">
              <Field>
                <FieldLabel htmlFor="loan-name">이름</FieldLabel>
                <Input
                  id="loan-name"
                  autoFocus={!loan}
                  maxLength={LOAN_NAME_MAX}
                  placeholder="주택담보대출"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="loan-principal">원금</FieldLabel>
                <WonInput id="loan-principal" value={principal} onChange={setPrincipal} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field>
                  <FieldLabel htmlFor="loan-rate">이율 (연)</FieldLabel>
                  <InputGroup>
                    <InputGroupInput
                      id="loan-rate"
                      inputMode="decimal"
                      autoComplete="off"
                      className="text-right tabular-nums"
                      value={rate}
                      // 숫자와 소수점만 (소수 셋째 자리까지)
                      onChange={(e) => {
                        const v = e.target.value.replace(/[^\d.]/g, "");
                        if (/^\d{0,3}(\.\d{0,3})?$/.test(v)) setRate(v);
                      }}
                    />
                    <InputGroupAddon align="inline-end">
                      <InputGroupText>%</InputGroupText>
                    </InputGroupAddon>
                  </InputGroup>
                </Field>
                <Field>
                  <FieldLabel htmlFor="loan-term">상환기간</FieldLabel>
                  <div className="flex gap-2">
                    <Input
                      id="loan-term"
                      inputMode="numeric"
                      autoComplete="off"
                      className="min-w-0 flex-1 text-right tabular-nums"
                      value={term}
                      onChange={(e) => setTerm(e.target.value.replace(/\D/g, "").slice(0, 3))}
                    />
                    <Select value={unit} onValueChange={(v) => setUnit(v as TermUnit)}>
                      <SelectTrigger aria-label="상환기간의 단위" className="w-20 shrink-0">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        <SelectGroup>
                          <SelectItem value="year">년</SelectItem>
                          <SelectItem value="month">개월</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </div>
                </Field>
              </div>
              <Field>
                <FieldLabel>상환방식</FieldLabel>
                <Segmented<LoanMethod>
                  label="상환방식"
                  value={method}
                  onChange={setMethod}
                  options={LOAN_METHODS.map((m) => ({ value: m, label: LOAN_METHOD_LABELS[m] }))}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="loan-paid">기록 전 납입 회차</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id="loan-paid"
                    inputMode="numeric"
                    autoComplete="off"
                    className="text-right tabular-nums"
                    value={paid}
                    onChange={(e) => setPaid(e.target.value.replace(/\D/g, "").slice(0, 3))}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupText>{months > 0 ? `/ ${months}회` : "회"}</InputGroupText>
                  </InputGroupAddon>
                </InputGroup>
              </Field>
            </FieldGroup>

            {(save.error || (tried && problem)) && (
              <p role="alert" className="text-destructive text-sm">
                {save.error ? errorMessage(save.error) : problem}
              </p>
            )}

            <div className="flex gap-2">
              {loan && (
                <Button
                  type="button"
                  variant="destructive"
                  size="lg"
                  aria-label="대출 지우기"
                  title="대출 지우기"
                  disabled={busy}
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 />
                </Button>
              )}
              <Button type="submit" size="lg" className="flex-1" disabled={busy}>
                {busy && <Loader2 className="animate-spin" />}
                {loan ? "저장" : "대출 추가"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      {loan && confirmDelete && (
        <ConfirmDialog
          title={`"${loan.name}" 대출을 지울까요?`}
          description="적어 둔 조건과 납입 내역이 함께 지워집니다."
          action="지우기"
          onConfirm={async () => {
            await api.ledger.deleteLoan(loan.id);
            cache.remove(loan.id);
            toast.success("대출을 지웠습니다");
            onClose();
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// 회차별 상환표
// ---------------------------------------------------------------------------------------------

/**
 * 회차별 상환표 (2026-11-26, 사용자가 정함: 펼치기 메뉴로 회차별 상환액과 원금을 표로 제공한다).
 * shadcn 의 Table 의 부품으로 그린다 (ReUI 의 data-grid 는 고치는 표를 위한 것이라 읽기만 하는 긴 표에는 무겁다).
 * 표가 길어(30년이면 360줄) 높이를 정해 두고 안에서 굴린다: 머리 줄은 붙어 있고, 펼치면 다음에 낼 회차가 보이는 자리로 간다.
 * 낸 회차는 옅게, 다음에 낼 회차는 칠해서 보인다. 중도상환은 그 회차 앞에 한 줄로 적는다.
 * 휴대폰에서는 자리가 좁아 이자 열을 감춘다 (상환액 − 원금이다)
 */
function Schedule({
  status,
  thisMonth,
  paidOn,
}: {
  status: LoanStatus;
  thisMonth: string;
  /** 회차 → 납입 내역에 적힌 날 (내역으로 낸 회차만) */
  paidOn: Map<number, string>;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = boxRef.current;
    const next = box?.querySelector<HTMLElement>("[data-next]");
    if (box && next) box.scrollTop = Math.max(0, next.offsetTop - box.clientHeight / 2);
  }, []);
  const num = "text-right tabular-nums";
  const row = (r: LoanInstallment) => {
    const isNext = r.n === status.paid + 1;
    return (
      <TableRow
        key={r.n}
        data-next={isNext || undefined}
        className={cn(r.n <= status.paid && "text-muted-foreground", isNext && "bg-primary/10 font-medium")}
      >
        <TableCell className="whitespace-nowrap">
          {r.n}
          {/* 납입 내역으로 낸 회차는 낸 날을, 아니면 그 회차의 달(다음 회차가 이번 달)을 적는다 */}
          <span className="text-muted-foreground ml-1.5 text-xs font-normal">
            {paidOn.has(r.n)
              ? shortDay(paidOn.get(r.n)!)
              : shortMonth(loanInstallmentMonth(r.n, status.paid, thisMonth))}
          </span>
        </TableCell>
        <TableCell className={num}>{r.payment.toLocaleString("ko-KR")}</TableCell>
        <TableCell className={num}>{r.principal.toLocaleString("ko-KR")}</TableCell>
        <TableCell className={cn(num, "hidden sm:table-cell")}>{r.interest.toLocaleString("ko-KR")}</TableCell>
        <TableCell className={num}>{r.balance.toLocaleString("ko-KR")}</TableCell>
      </TableRow>
    );
  };
  return (
    <div ref={boxRef} className="relative max-h-96 overflow-auto rounded-lg border">
      <table className="w-full text-sm">
        <TableHeader className="bg-muted sticky top-0 z-[1]">
          <TableRow>
            <TableHead>회차</TableHead>
            <TableHead className="text-right">상환액</TableHead>
            <TableHead className="text-right">원금</TableHead>
            <TableHead className="hidden text-right sm:table-cell">이자</TableHead>
            <TableHead className="text-right">남은 원금</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {status.schedule.flatMap((r) =>
            r.prepaid > 0
              ? [
                  <TableRow key={`pre-${r.n}`} className="bg-muted/40">
                    <TableCell colSpan={5} className="text-center text-xs">
                      중도상환 {won(r.prepaid)}
                    </TableCell>
                  </TableRow>,
                  row(r),
                ]
              : [row(r)],
          )}
        </TableBody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 대출 카드
// ---------------------------------------------------------------------------------------------

type EntryKind = "payment" | "prepay";

const ENTRY_KIND_LABELS: Record<EntryKind, string> = { payment: "원리금", prepay: "중도상환" };

/** 납입 내역의 한 줄 (원리금이나 중도상환) */
type HistoryEntry =
  | { kind: "payment"; key: string; date: string; n: number; amount: number; payment: LoanPayment }
  | { kind: "prepay"; key: string; date: string | null; after: number; amount: number; index: number };

/**
 * 납입 내역 (2026-11-26, 사용자가 정함: 납입일자 · 구분(원리금, 중도상환) · 금액의 표에서 내역을 추가하고 삭제한다.
 * 가계부와는 잇지 않는다: 따로 적는다). 위의 칸에 날짜 · 구분 · 금액을 적고 '추가'를 누르면 표에 들어가고, 줄마다 X 로 지운다.
 * 원리금 줄의 수가 납입 완료 회차가 되고 (날짜 순서로 회차를 받는다), 중도상환은 그 날짜까지 낸 회차 뒤에 갚은 것으로 다시 계산한다.
 * 원리금을 고르면 금액에 다음 회차의 원리금을 채워 둔다 (다르게 냈으면 고쳐 적는다: 낸 돈은 기록만 한다).
 * 표는 shadcn 의 Table 부품 (상환표와 같은 모양), 구분은 Select, 날짜는 DateField, 금액은 WonInput 이다.
 * ReUI 의 data-grid 는 엑셀처럼 고치는 표를 위한 것이라 세 칸짜리 내역에는 무겁다
 */
function History({
  loan,
  status,
  onRemove,
}: {
  loan: LedgerLoan;
  status: LoanStatus;
  onRemove: (entry: HistoryEntry) => void;
}) {
  const cache = useLoanCache();
  const [date, setDate] = useState(todayString());
  const [kind, setKind] = useState<EntryKind>("payment");
  const nextPayment = (s: LoanStatus) => s.next?.payment ?? null;
  const [amount, setAmount] = useState<number | null>(nextPayment(status));

  // 중도상환은 그 날짜까지 낸 회차 뒤에 갚은 것이다: 그때 남은 원금보다 많이 갚을 수 없다
  const balanceThen = loanStatus({ ...loan, paid: loanPaidBy(loan, date) }).balance;
  const problem =
    kind === "payment"
      ? status.paid >= status.total
        ? "모든 회차를 냈습니다"
        : null
      : loan.prepayments.length >= LOAN_PREPAYMENTS_MAX
        ? `중도상환은 ${LOAN_PREPAYMENTS_MAX}번까지 적을 수 있습니다`
        : amount !== null && amount > balanceThen
          ? `그때 남은 원금(${won(balanceThen)})보다 많습니다`
          : null;

  const add = useMutation({
    mutationFn: () =>
      kind === "payment"
        ? api.ledger.addLoanPayment(loan.id, { date, amount: amount! })
        : api.ledger.updateLoan(loan.id, { prepayments: [...loan.prepayments, { date, amount: amount! }] }),
    onSuccess: (saved) => {
      cache.put(saved);
      // 다음 줄을 적기 좋게: 원리금이면 그다음 회차의 원리금을 채워 둔다
      setAmount(kind === "payment" ? nextPayment(loanStatus(saved)) : null);
    },
  });
  const busy = add.isPending;

  function pickKind(next: EntryKind) {
    setKind(next);
    setAmount(next === "payment" ? nextPayment(status) : null);
    add.reset();
  }

  const entries: HistoryEntry[] = [
    ...loan.payments.map((p, i) => ({
      kind: "payment" as const,
      key: `p-${p.id}`,
      date: p.date,
      n: loan.paidBefore + i + 1,
      amount: p.amount,
      payment: p,
    })),
    ...loan.prepayments.map((p, i) => ({
      kind: "prepay" as const,
      key: `r-${i}`,
      date: p.date ?? null,
      after: p.after,
      amount: p.amount,
      index: i,
    })),
  ].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));

  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (amount && !problem) add.mutate();
        }}
      >
        <DateField className="w-[10.5rem]" value={date} onChange={setDate} />
        <Select value={kind} onValueChange={(v) => pickKind(v as EntryKind)}>
          <SelectTrigger aria-label="구분" className="w-[6.5rem]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectGroup>
              <SelectItem value="payment">원리금</SelectItem>
              <SelectItem value="prepay">중도상환</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        <div className="min-w-36 flex-1">
          <WonInput aria-label="금액" value={amount} onChange={setAmount} aria-invalid={!!problem && kind === "prepay"} />
        </div>
        <Button type="submit" disabled={!amount || !!problem || busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Plus />}
          추가
        </Button>
      </form>
      {(problem || add.error) && (
        <p role="alert" className="text-destructive -mt-1 text-sm">
          {add.error ? errorMessage(add.error) : problem}
        </p>
      )}

      <div className="max-h-80 overflow-auto rounded-lg border">
        <table className="w-full text-sm">
          <TableHeader className="bg-muted sticky top-0 z-[1]">
            <TableRow>
              <TableHead>납입일자</TableHead>
              <TableHead>구분</TableHead>
              <TableHead className="text-right">금액</TableHead>
              <TableHead className="w-8">
                <span className="sr-only">삭제</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4} className="text-muted-foreground h-16 text-center">
                  적은 납입 내역이 없습니다
                </TableCell>
              </TableRow>
            ) : (
              entries.map((e) => (
                <TableRow key={e.key}>
                  <TableCell className="tabular-nums">
                    {e.date ? (
                      <>
                        {/* 휴대폰에서는 짧게 (26.11.25): 표가 화면 너비에 들어가게 */}
                        <span className="sm:hidden">{shortDay(e.date)}</span>
                        <span className="hidden sm:inline">{dotDay(e.date)}</span>
                      </>
                    ) : (
                      // 날짜를 적지 않던 때의 중도상환은 회차로 남아 있다
                      <span className="text-muted-foreground">{e.kind === "prepay" ? `${e.after}회차 후` : "—"}</span>
                    )}
                  </TableCell>
                  <TableCell>{ENTRY_KIND_LABELS[e.kind]}</TableCell>
                  <TableCell className="text-right tabular-nums">{e.amount.toLocaleString("ko-KR")}</TableCell>
                  <TableCell className="p-0 text-center">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`${e.date ? dotDay(e.date) : ""} ${ENTRY_KIND_LABELS[e.kind]} 삭제`}
                      title="삭제"
                      onClick={() => onRemove(e)}
                    >
                      <X />
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </table>
      </div>
      {loan.paidBefore > 0 && (
        <p className="text-muted-foreground text-xs">기록 전에 {loan.paidBefore}회를 냈습니다</p>
      )}
    </div>
  );
}

/**
 * 중도상환 시뮬레이션 (2026-11-26, 사용자가 정함: 중도상환을 하면 원리금이 얼마가 되는지 시뮬레이션한다. 날짜(기본값 오늘)와 금액을 적는다).
 * 적어 두지 않고 계산만 한다: 그 날짜까지 낸 회차 뒤에 갚는다고 보고(납입 내역의 중도상환과 같은 계산, shared 의 loanPaidBy · loanStatus),
 * 그 뒤 첫 회차의 원리금 · 남은 원금 · 남은 이자를 지금과 견줘 보인다 (만기는 그대로, 원리금이 줄어든다).
 * 마음에 들면 '납입 내역에 적기'로 바로 중도상환을 적을 수 있다.
 * 칸은 DateField · WonInput, 견주기는 dl 의 줄들 (예전 중도상환 창의 '바뀔 값 미리 보기'와 같은 모양)
 */
function PrepaySimulator({ loan }: { loan: LedgerLoan }) {
  const cache = useLoanCache();
  const [date, setDate] = useState(todayString());
  const [amount, setAmount] = useState<number | null>(null);
  /** 그 날짜까지 낸 회차: 그 뒤에 갚는다 */
  const paidThen = loanPaidBy(loan, date);
  const before = loanStatus({ ...loan, paid: paidThen });
  const over = amount !== null && amount > before.balance;
  const after =
    amount && !over
      ? loanStatus({ ...loan, paid: paidThen, prepayments: [...loan.prepayments, { after: paidThen, amount, date }] })
      : null;
  const full = loan.prepayments.length >= LOAN_PREPAYMENTS_MAX;
  const save = useMutation({
    mutationFn: () => api.ledger.updateLoan(loan.id, { prepayments: [...loan.prepayments, { date, amount: amount! }] }),
    onSuccess: (saved) => {
      cache.put(saved);
      toast.success("중도상환을 납입 내역에 적었습니다");
      setAmount(null);
    },
  });

  const row = (label: string, was: number, next: number | null, note?: string) => (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right tabular-nums">
        {next === null ? (
          <span className="font-medium">{won(was)}</span>
        ) : (
          <>
            <span className="text-muted-foreground line-through">{won(was)}</span>
            <span className="mx-1.5" aria-hidden="true">
              →
            </span>
            <span className="font-semibold">{won(next)}</span>
            {note && <span className="text-primary-ink ml-1.5 text-xs">{note}</span>}
          </>
        )}
      </dd>
    </div>
  );
  const nextBefore = before.next?.payment ?? 0;
  const nextAfter = after ? (after.next?.payment ?? 0) : null;
  const saved = after ? before.interestLeft - after.interestLeft : 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={`sim-date-${loan.id}`}>중도상환 날짜</FieldLabel>
          <DateField id={`sim-date-${loan.id}`} className="w-full" value={date} onChange={setDate} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`sim-amount-${loan.id}`}>중도상환 금액</FieldLabel>
          <WonInput id={`sim-amount-${loan.id}`} value={amount} onChange={setAmount} aria-invalid={over} />
        </Field>
      </div>
      <p className="text-muted-foreground text-xs">
        {paidThen}회차까지 낸 뒤에 갚는 것으로 계산합니다{before.next ? ` (다음 ${before.next.n}회차부터 바뀝니다)` : ""}.
      </p>
      <dl className="bg-muted/50 flex flex-col gap-2 rounded-lg p-3 text-sm">
        {row("월 원리금", nextBefore, nextAfter, nextAfter !== null ? `−${won(nextBefore - nextAfter)}` : undefined)}
        {row("남은 원금", before.balance, after ? after.balance : null)}
        {row("남은 이자", before.interestLeft, after ? after.interestLeft : null, after ? `−${won(saved)}` : undefined)}
      </dl>
      {(over || save.error || (after && full)) && (
        <p role="alert" className="text-destructive text-sm">
          {save.error
            ? errorMessage(save.error)
            : over
              ? `그때 남은 원금(${won(before.balance)})보다 많습니다`
              : `중도상환은 ${LOAN_PREPAYMENTS_MAX}번까지 적을 수 있습니다`}
        </p>
      )}
      {after && !full && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={save.isPending}
          onClick={() => save.mutate()}
        >
          {save.isPending && <Loader2 className="animate-spin" />}
          납입 내역에 적기
        </Button>
      )}
    </div>
  );
}

/**
 * 대출 카드 (2026-11-26, 사용자가 정함). 원금 · 이율 · 상환기간 · 상환방식을 정해 두고 납입 내역을 적으면
 * 월 원리금과 남은 원금을 보여 준다. 회차별 상환표와 납입 내역은 펼쳐서 보고, 중도상환을 적으면 다시 계산한다. 연도별 원금은 그래프로.
 * 납입 완료 회차는 손으로 고치지 않는다: 기록 전 납입 회차(대출 속성) + 납입 내역의 원리금 줄 수다 (같은 날 사용자가 정함: 날짜별 원리금을 적는다).
 * 원리금과 중도상환은 납입 내역의 표에서 적는다 (같은 날 사용자가 정함: 따로 있던 '원리금 납입' · '중도상환' 창은 없앴다).
 * 구성: shadcn 의 Card (ReUI 의 chart 예제들이 차트를 담는 것과 같은 틀), 얼마나 갚았는지는 Progress,
 * 상환표와 내역은 Collapsible 로 펼친다
 */
function LoanCard({ loan, thisMonth }: { loan: LedgerLoan; thisMonth: string }) {
  const cache = useLoanCache();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState<HistoryEntry | null>(null);
  const [open, setOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [simOpen, setSimOpen] = useState(false);

  const status = loanStatus(loan);
  const years = loanYears(status.schedule, status.paid, thisMonth);
  const percent = loan.principal > 0 ? Math.round((1 - status.balance / loan.principal) * 100) : 0;
  const paidOn = new Map(loan.payments.map((p, i) => [loan.paidBefore + i + 1, p.date]));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 truncate">{loan.name}</span>
          <Badge variant="outline">{LOAN_METHOD_LABELS[loan.method]}</Badge>
          {status.done && <Badge variant="success-light">상환 완료</Badge>}
        </CardTitle>
        <CardDescription className="break-keep">
          원금 {won(loan.principal)} · 연 {loan.rate}% · {termLabel(loan.months)}
        </CardDescription>
        <CardAction>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`${loan.name} 대출 속성`}
            title="대출 속성"
            onClick={() => setEditing(true)}
          >
            <Settings2 />
          </Button>
        </CardAction>
      </CardHeader>
      {/* 카드가 넓을 때만 두 단으로 나눈다 (왼쪽에 값과 회차, 오른쪽에 그래프). 화면이 아니라 카드의 너비를 본다:
          메뉴를 펴 둔 타블렛에서는 화면이 넓어도 카드가 좁다 */}
      <CardContent className="@container/loan flex flex-col gap-5">
        <div className="grid gap-5 @2xl/loan:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] @2xl/loan:gap-6">
          <div className="flex flex-col gap-4">
            <dl className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-0.5">
                <dt className="text-muted-foreground text-xs">월 원리금</dt>
                <dd className="text-lg leading-tight font-semibold whitespace-nowrap tabular-nums">
                  {won(status.next?.payment ?? 0)}
                </dd>
                {status.next && (
                  <dd className="text-muted-foreground text-xs break-keep tabular-nums">
                    원금 {status.next.principal.toLocaleString("ko-KR")} + 이자{" "}
                    {status.next.interest.toLocaleString("ko-KR")}
                  </dd>
                )}
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-muted-foreground text-xs">남은 원금</dt>
                <dd className="text-lg leading-tight font-semibold whitespace-nowrap tabular-nums">
                  {won(status.balance)}
                </dd>
                <dd className="text-muted-foreground text-xs break-keep tabular-nums">
                  남은 이자 {won(status.interestLeft)}
                </dd>
              </div>
            </dl>
            {status.next && <PaymentGapNote label="월 원리금은 실제 납부액과 조금 다를 수 있어요" />}
            <div className="flex flex-col gap-2">
              <span className="flex items-baseline gap-2 text-sm whitespace-nowrap">
                <span className="font-medium">납입 완료 회차</span>
                <span className="tabular-nums">
                  <span className="font-semibold">{status.paid}</span>
                  <span className="text-muted-foreground"> / {status.total}회</span>
                </span>
              </span>
              <Progress value={percent} aria-label={`원금의 ${percent}% 를 갚았습니다`} />
              <p className="text-muted-foreground text-xs">원금의 {percent}% 를 갚았습니다</p>
            </div>
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-sm font-medium">
              연도별 원금 <span className="text-muted-foreground font-normal">· 연말에 남는 원금</span>
            </h3>
            <Suspense fallback={<Skeleton className="h-44 w-full rounded-lg" />}>
              <LoanChart years={years} thisYear={Number(thisMonth.slice(0, 4))} />
            </Suspense>
          </div>
        </div>

        {!status.done && (
          <Collapsible open={simOpen} onOpenChange={setSimOpen} className="flex flex-col gap-3">
            <CollapsibleTrigger asChild>
              <Button variant="outline" size="sm" className="group/sim self-start">
                <ChevronDown className="transition-transform group-data-[state=open]/sim:rotate-180" />
                중도상환 시뮬레이션 {simOpen ? "접기" : "펼치기"}
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <PrepaySimulator loan={loan} />
            </CollapsibleContent>
          </Collapsible>
        )}

        <Collapsible open={historyOpen} onOpenChange={setHistoryOpen} className="flex flex-col gap-3">
          <CollapsibleTrigger asChild>
            <Button variant="outline" size="sm" className="group/history self-start">
              <ChevronDown className="transition-transform group-data-[state=open]/history:rotate-180" />
              납입 내역 {historyOpen ? "접기" : "펼치기"}
              <span className="text-muted-foreground tabular-nums">
                {loan.payments.length + loan.prepayments.length}
              </span>
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <History loan={loan} status={status} onRemove={setRemoving} />
          </CollapsibleContent>
        </Collapsible>

        <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-3">
          <CollapsibleTrigger asChild>
            <Button variant="outline" size="sm" className="group/schedule self-start">
              <ChevronDown className="transition-transform group-data-[state=open]/schedule:rotate-180" />
              회차별 상환표 {open ? "접기" : "펼치기"}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <Schedule status={status} thisMonth={thisMonth} paidOn={paidOn} />
          </CollapsibleContent>
        </Collapsible>
      </CardContent>

      {editing && <LoanDialog loan={loan} onClose={() => setEditing(false)} />}
      {removing && (
        <ConfirmDialog
          title={`이 ${ENTRY_KIND_LABELS[removing.kind]} 내역을 삭제할까요?`}
          description={`${removing.date ? dotDay(removing.date) : `${removing.kind === "prepay" ? removing.after : ""}회차 후`} · ${won(removing.amount)}. 삭제하면 납입 완료 회차와 남은 원금을 다시 계산합니다.`}
          action="삭제"
          onConfirm={async () => {
            const saved =
              removing.kind === "payment"
                ? await api.ledger.deleteLoanPayment(loan.id, removing.payment.id)
                : await api.ledger.updateLoan(loan.id, {
                    prepayments: loan.prepayments.filter((_, i) => i !== removing.index),
                  });
            cache.put(saved);
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
// 대출 보기
// ---------------------------------------------------------------------------------------------

/**
 * 가계부의 대출 (2026-11-26, 사용자가 정함): '대출 추가'를 누르면 대출 카드가 생긴다. 대출은 나만 본다.
 * 회차의 달은 적어 두지 않는다: 다음에 낼 회차가 이번 달이라고 본다 (shared 의 loan.ts).
 * recharts 를 쓰는 차트가 들어 있어 이 파일도 대출 보기를 열 때에야 받는다 (LedgerPage 의 lazy)
 */
export default function LoansView() {
  const loans = useQuery({ queryKey: LOANS_KEY, queryFn: api.ledger.loans });
  const [adding, setAdding] = useState(false);
  const thisMonth = currentYearMonth();

  if (loans.isPending) return <ListSkeleton />;
  if (loans.isError)
    return <ErrorState message={errorMessage(loans.error)} onRetry={() => void loans.refetch()} />;

  const statuses = loans.data.map((l) => loanStatus(l));
  const balance = statuses.reduce((a, s) => a + s.balance, 0);
  const monthly = statuses.reduce((a, s) => a + (s.next?.payment ?? 0), 0);

  return (
    <div className="flex flex-col gap-4">
      {loans.data.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>등록한 대출이 없습니다</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => setAdding(true)}>
              <Plus />
              대출 추가
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <dl className="flex flex-wrap gap-x-6 gap-y-2">
              <div className="flex flex-col">
                <dt className="text-muted-foreground text-xs">남은 원금 합계</dt>
                <dd className="text-xl font-semibold tabular-nums">{won(balance)}</dd>
              </div>
              <div className="flex flex-col">
                <dt className="text-muted-foreground text-xs">월 원리금 합계</dt>
                <dd className="text-xl font-semibold tabular-nums">{won(monthly)}</dd>
                <dd>
                  <PaymentGapNote />
                </dd>
              </div>
            </dl>
            <Button onClick={() => setAdding(true)}>
              <Plus />
              대출 추가
            </Button>
          </div>
          {loans.data.map((loan) => (
            <LoanCard key={loan.id} loan={loan} thisMonth={thisMonth} />
          ))}
        </>
      )}
      {adding && <LoanDialog loan={null} onClose={() => setAdding(false)} />}
    </div>
  );
}
