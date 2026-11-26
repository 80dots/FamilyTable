import { Panel } from "@/components/Panel";
import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Loader2, Sparkles, X } from "lucide-react";
import {
  LEDGER_ASSIST_TEXT_MAX,
  type CreateLedgerRow,
  type LedgerCategory,
  type LedgerSuggestion,
  type LedgerTable,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { todayString, won } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { putRow } from "./store";

/** 화면에서 제안을 가려내기 위한 번호를 붙인다 (서버의 제안에는 id 가 없다) */
interface Item {
  key: number;
  suggestion: LedgerSuggestion;
}

/** 제안을 이 표의 줄로 바꾼다: 표에 있는 열에만 값을 넣는다 */
function toRow(table: LedgerTable, s: LedgerSuggestion): CreateLedgerRow {
  const has = (c: LedgerTable["columns"][number]) => table.columns.includes(c);
  return {
    amount: s.amount,
    ...(has("date") ? { date: s.date } : {}),
    ...(has("kind") ? { kind: s.kind } : {}),
    ...(has("category") ? { categoryId: s.categoryId } : {}),
    // 내용은 '내용' 열에, 없으면 '이름' 열에 적는다
    ...(has("memo") ? { memo: s.memo } : has("name") ? { name: s.memo } : {}),
  };
}

function SuggestionRow({
  item,
  table,
  categoryNames,
  onDone,
}: {
  item: Item;
  table: LedgerTable;
  categoryNames: Map<string, string>;
  /** 넣었거나 버렸다 → 목록에서 뺀다 */
  onDone: (item: Item) => void;
}) {
  const qc = useQueryClient();
  const s = item.suggestion;
  const add = useMutation({
    mutationFn: () => api.ledger.createRow(table.id, toRow(table, s)),
    onSuccess: (row) => {
      putRow(qc, table.yearMonth, row);
      onDone(item);
    },
  });
  const details = [
    s.date ? `${Number(s.date.slice(8))}일` : null,
    s.categoryId ? categoryNames.get(s.categoryId) : null,
    s.memo,
  ].filter(Boolean);
  // '구분' 열이 없는 표는 한 가지(지출 또는 수입)만 적는다 → 다른 종류의 제안은 그 표의 종류로 들어간다고 알린다
  const otherKind = !table.columns.includes("kind") && s.kind !== table.defaultKind;

  return (
    <li className="flex flex-col gap-2 p-3">
      <div className="flex items-baseline gap-3 text-sm">
        <span className="min-w-0 flex-1 truncate">{details.join(" · ") || "내용 없음"}</span>
        <span className={cn("shrink-0 font-medium", s.kind === "income" && "text-primary-ink")}>
          {s.kind === "income" ? "+" : ""}
          {won(s.amount)}
        </span>
      </div>
      <div className="flex gap-2">
        <Button size="sm" disabled={add.isPending} onClick={() => add.mutate()}>
          {add.isPending && <Loader2 className="animate-spin" />}
          표에 넣기
        </Button>
        <Button size="sm" variant="ghost" disabled={add.isPending} onClick={() => onDone(item)}>
          <X />
          버리기
        </Button>
      </div>
      {otherKind && (
        <p className="text-muted-foreground text-xs">
          이 표는 {table.defaultKind === "income" ? "수입" : "지출"}만 적는 표입니다. 넣으면{" "}
          {table.defaultKind === "income" ? "수입" : "지출"}으로 합산됩니다.
        </p>
      )}
      {add.error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(add.error)}
        </p>
      )}
    </li>
  );
}

/**
 * (2026-11-24 부터 화면에 쓰이지 않는다: 표 카드의 AI 단추를 뺐다. 다시 쓸 때를 위해 남겨 둔다.)
 * 말로 적기: 글을 보내면 AI 가 이 표에 넣을 줄의 제안을 만든다.
 * 제안은 "표에 넣기"를 눌러야 표에 들어가고, 들어간 줄은 여느 줄처럼 고칠 수 있다.
 */
export function Assist({
  table,
  categories,
}: {
  table: LedgerTable;
  categories: LedgerCategory[];
}) {
  const [text, setText] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [empty, setEmpty] = useState(false);
  const nextKey = useRef(0);
  const warmed = useRef(false);
  const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
  const assist = useMutation({
    mutationFn: (value: string) =>
      api.ledger.assist({ text: value, tableId: table.id, today: todayString() }),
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
    <div className="flex flex-col gap-3">
      <form onSubmit={submit} className="flex gap-2">
        <div className="relative flex-1">
          <Sparkles className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
          <Input
            aria-label="말로 적기"
            autoComplete="off"
            autoFocus
            maxLength={LEDGER_ASSIST_TEXT_MAX}
            placeholder="말로 적기: 어제 이마트 5만3천원"
            className="pl-9"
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
          aria-label="보내기"
          disabled={assist.isPending || !text.trim()}
        >
          {assist.isPending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
        </Button>
      </form>
      {assist.isPending && (
        <p role="status" className="text-muted-foreground text-sm">
          AI 가 줄로 바꾸는 중입니다. 조금 걸릴 수 있습니다.
        </p>
      )}
      {assist.error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(assist.error)}
        </p>
      )}
      {empty && !assist.isPending && (
        <p role="status" className="text-muted-foreground text-sm">
          적을 것을 찾지 못했습니다. 무엇에 얼마를 썼는지 써 보세요.
        </p>
      )}
      {items.length > 0 && (
        <Panel as="ul" flush className="flex flex-col divide-y">
          {items.map((item) => (
            <SuggestionRow
              key={item.key}
              item={item}
              table={table}
              categoryNames={categoryNames}
              onDone={remove}
            />
          ))}
        </Panel>
      )}
    </div>
  );
}
