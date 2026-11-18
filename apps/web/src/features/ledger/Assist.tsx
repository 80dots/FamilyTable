import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Loader2, Lock, Sparkles, Users, X } from "lucide-react";
import { LEDGER_ASSIST_TEXT_MAX, type LedgerSuggestion } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { dayLabel, monthLabel, todayString, won } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CategoryMap } from "./parts";

/** 화면에서 제안을 가려내기 위한 번호를 붙인다 (서버의 제안에는 id 가 없다) */
interface Item {
  key: number;
  suggestion: LedgerSuggestion;
}

function SuggestionRow({
  item,
  yearMonth,
  categories,
  onEdit,
  onDone,
}: {
  item: Item;
  /** 보고 있는 달. 제안이 다른 달의 것이면 그 달을 적어 보여 준다 */
  yearMonth: string;
  categories: CategoryMap;
  onEdit: (item: Item) => void;
  /** 적었거나 버렸다 → 목록에서 뺀다 */
  onDone: (item: Item) => void;
}) {
  const qc = useQueryClient();
  const s = item.suggestion;
  const category = s.categoryId ? categories.get(s.categoryId) : undefined;
  const save = useMutation({
    mutationFn: () =>
      api.ledger.createEntry({
        yearMonth: s.yearMonth,
        occurredOn: s.occurredOn,
        kind: s.kind,
        amount: s.amount,
        categoryId: s.categoryId!,
        memo: s.memo,
        visibility: s.visibility,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["ledger"] });
      onDone(item);
    },
  });
  const Icon = s.visibility === "family" ? Users : Lock;
  const when = [
    s.yearMonth !== yearMonth ? monthLabel(s.yearMonth) : null,
    s.occurredOn ? dayLabel(s.occurredOn) : "날짜 없음",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <li className="flex flex-col gap-3 p-4">
      <div className="flex items-start gap-3">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-1.5 font-medium">
            <span className={cn("truncate", !category && "text-destructive")}>
              {category?.name ?? "분류를 골라야 합니다"}
            </span>
            <Icon
              className="text-muted-foreground size-3.5 shrink-0"
              aria-label={s.visibility === "family" ? "가족 공개" : "비공개"}
            />
          </span>
          <span className="text-muted-foreground truncate text-sm">
            {[when, s.memo].filter(Boolean).join(" · ")}
          </span>
        </span>
        <span className={cn("shrink-0 font-medium", s.kind === "income" && "text-primary")}>
          {s.kind === "income" ? "+" : ""}
          {won(s.amount)}
        </span>
      </div>
      <div className="flex gap-2">
        {category && (
          <Button size="sm" disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="animate-spin" />}
            이대로 적기
          </Button>
        )}
        <Button
          size="sm"
          variant={category ? "outline" : "default"}
          disabled={save.isPending}
          onClick={() => onEdit(item)}
        >
          {category ? "고쳐서 적기" : "분류 고르기"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          disabled={save.isPending}
          onClick={() => onDone(item)}
        >
          <X />
          버리기
        </Button>
      </div>
      {save.error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(save.error)}
        </p>
      )}
    </li>
  );
}

/**
 * 말로 적기: 글을 보내면 AI 가 항목의 제안을 만든다.
 * 제안은 구성원이 "이대로 적기"나 "고쳐서 적기"를 눌러야 가계부에 들어간다.
 */
export function Assist({
  yearMonth,
  categories,
  onEdit,
}: {
  yearMonth: string;
  categories: CategoryMap;
  /** 제안을 항목 대화상자에서 고친다. 적으면 saved 를 부른다 */
  onEdit: (suggestion: LedgerSuggestion, saved: () => void) => void;
}) {
  const [text, setText] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [empty, setEmpty] = useState(false);
  const nextKey = useRef(0);
  const warmed = useRef(false);
  const assist = useMutation({
    mutationFn: (value: string) =>
      api.ledger.assist({ text: value, yearMonth, today: todayString() }),
    onSuccess: (res) => {
      setText("");
      setEmpty(res.suggestions.length === 0);
      setItems((prev) => [
        ...prev,
        ...res.suggestions.map((suggestion) => ({ key: nextKey.current++, suggestion })),
      ]);
    },
  });
  const remove = (item: Item) => setItems((prev) => prev.filter((x) => x.key !== item.key));

  function submit(e: FormEvent) {
    e.preventDefault();
    const value = text.trim();
    if (!value || assist.isPending) return;
    setEmpty(false);
    assist.mutate(value);
  }

  return (
    <section className="flex flex-col gap-3">
      <form onSubmit={submit} className="flex gap-2">
        <div className="relative flex-1">
          <Sparkles className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
          <Input
            aria-label="말로 적기"
            autoComplete="off"
            maxLength={LEDGER_ASSIST_TEXT_MAX}
            placeholder="말로 적기: 어제 이마트 5만3천원"
            className="h-11 pl-9"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onFocus={() => {
              // 곧 물을 것이다 → 서버가 미리 준비한다 (NAS 방식은 띄우는 데 몇 초가 걸린다)
              if (warmed.current) return;
              warmed.current = true;
              void api.ledger.assistWarm().catch(() => {});
            }}
          />
        </div>
        <Button
          type="submit"
          size="icon"
          className="size-11"
          aria-label="보내기"
          disabled={assist.isPending || !text.trim()}
        >
          {assist.isPending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
        </Button>
      </form>
      {assist.isPending && (
        <p role="status" className="text-muted-foreground text-sm">
          AI 가 항목으로 바꾸는 중입니다. 조금 걸릴 수 있습니다.
        </p>
      )}
      {assist.error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(assist.error)}
        </p>
      )}
      {empty && !assist.isPending && (
        <p role="status" className="text-muted-foreground text-sm">
          적을 항목을 찾지 못했습니다. 무엇에 얼마를 썼는지 써 보세요.
        </p>
      )}
      {items.length > 0 && (
        <div className="flex flex-col gap-2">
          <h2 className="text-muted-foreground text-sm font-medium">
            AI 의 제안 {items.length}개 · 확인해야 가계부에 들어갑니다
          </h2>
          <ul className="flex flex-col divide-y rounded-xl border">
            {items.map((item) => (
              <SuggestionRow
                key={item.key}
                item={item}
                yearMonth={yearMonth}
                categories={categories}
                onEdit={(it) => onEdit(it.suggestion, () => remove(it))}
                onDone={remove}
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
