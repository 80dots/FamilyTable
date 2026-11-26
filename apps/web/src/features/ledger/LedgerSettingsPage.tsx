import { PageHeader } from "@/components/PageHeader";
import { ErrorState, ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Lock, Pencil, Plus, X } from "lucide-react";
import { toast } from "sonner";
import {
  LEDGER_CATEGORY_NAME_MAX,
  LEDGER_METHOD_NAME_MAX,
  LEDGER_RESET_WORD,
  type LedgerCategory,
  type LedgerKind,
  type LedgerResetItem,
  type LedgerResetScope,
  type PatchCategory,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { categoryTint } from "./prefs";
import {
  ColorPicker,
  ColorPickerClear,
  ColorPickerContent,
  ColorPickerSwatch,
  ColorPickerSwatches,
  ColorPickerTrigger,
} from "@/components/reui/color-picker";
import { useAuth, useIsAdmin } from "@/app/auth";
import { Badge } from "@/components/reui/badge";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const KIND_LABEL: Record<LedgerKind, string> = { expense: "지출", income: "수입" };

/** 분류의 색으로 고를 수 있게 늘어놓는 색 (밝은 화면과 어두운 화면 모두에서 옅게 칠해도 가려지는 색들) */
const CATEGORY_COLORS = [
  { value: "#ef4444", label: "빨강" },
  { value: "#f97316", label: "주황" },
  { value: "#eab308", label: "노랑" },
  { value: "#22c55e", label: "초록" },
  { value: "#14b8a6", label: "청록" },
  { value: "#3b82f6", label: "파랑" },
  { value: "#8b5cf6", label: "보라" },
  { value: "#ec4899", label: "분홍" },
  { value: "#64748b", label: "회색" },
];

/** 색 고르개의 말 */
const COLOR_WORDS = {
  labels: {
    placeholder: "색 고르기",
    panelLabel: "색 고르기",
    openPicker: "색 고르개 열기",
    area: "색",
    hue: "색상",
    saturation: "채도",
    brightness: "밝기",
    lightness: "밝기",
    chroma: "채도",
    red: "빨강",
    green: "초록",
    blue: "파랑",
    alpha: "투명도",
    hex: "색값",
    format: "색값의 형식",
    eyeDropper: "화면에서 색 따오기",
    copy: "색값 복사",
    copied: "복사했습니다",
    clear: "색 없음",
    swatches: "색 목록",
  },
};

/**
 * 분류의 색을 고른다. ReUI 의 Color Picker (예제 "Preset Swatches", c-color-picker-5 의 구성):
 * 동그란 색들에서 고르고, + 단추로 전체 색 고르개를 열어 아무 색이나 정한다. 정한 색은 표의 분류 칸을 옅게 칠한다.
 * 끌어 고르는 동안에는 화면만 바꾸고, 손을 떼었을 때 저장한다
 */
function CategoryColor({
  category,
  disabled,
  onSave,
}: {
  category: LedgerCategory;
  disabled: boolean;
  onSave: (color: string | null) => void;
}) {
  const [color, setColor] = useState<string | null>(category.color);
  // 다른 기기에서 바꾼 색이 오면 따른다
  const [seen, setSeen] = useState(category.color);
  if (seen !== category.color) {
    setSeen(category.color);
    setColor(category.color);
  }
  const custom = !!color && !CATEGORY_COLORS.some((c) => c.value === color.toLowerCase());
  return (
    <ColorPicker
      value={color}
      onValueChange={setColor}
      onValueCommit={(value) => {
        const next = value && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : null;
        if (next !== category.color) onSave(next);
      }}
      disabled={disabled}
      aria-label={`${category.name} 의 색`}
      i18n={COLOR_WORDS}
    >
      <div className="flex items-center gap-2">
        <ColorPickerSwatches
          colors={CATEGORY_COLORS}
          shape="circle"
          aria-label={`${category.name} 의 색`}
          className="min-w-0 flex-1 [--color-picker-swatch-size:--spacing(6)]"
        />
        {/* + 는 전체 색 고르개를 연다. 목록에 없는 색을 정했으면 그 색을 보여 준다 */}
        <ColorPickerTrigger size="icon-sm" aria-label="다른 색 고르기" title="다른 색 고르기">
          {custom ? <ColorPickerSwatch shape="circle" /> : <Plus aria-hidden="true" />}
        </ColorPickerTrigger>
        <ColorPickerContent align="end" />
        {color && (
          <ColorPickerClear variant="ghost" size="sm" className="text-muted-foreground shrink-0">
            색 없음
          </ColorPickerClear>
        )}
      </div>
    </ColorPicker>
  );
}

function useRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["ledger"] });
}

function CategoryRow({ category }: { category: LedgerCategory }) {
  const refresh = useRefresh();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(category.name);
  const patch = useMutation({
    mutationFn: (p: PatchCategory) => api.ledger.updateCategory(category.id, p),
    onSuccess: () => {
      setRenaming(false);
      return refresh();
    },
  });

  function submitName(e: FormEvent) {
    e.preventDefault();
    const next = name.trim();
    if (!next || next === category.name) setRenaming(false);
    else patch.mutate({ name: next });
  }

  if (category.archived) {
    return (
      <li className="flex items-center gap-2 p-4">
        <span className="text-muted-foreground min-w-0 flex-1 truncate">{category.name}</span>
        <Button
          size="sm"
          variant="outline"
          disabled={patch.isPending}
          onClick={() => patch.mutate({ archived: false })}
        >
          다시 쓰기
        </Button>
      </li>
    );
  }

  return (
    <li className="flex flex-col gap-2 p-4">
      {renaming ? (
        <form onSubmit={submitName} className="flex gap-2">
          <Input
            autoFocus
            aria-label="분류 이름"
            maxLength={LEDGER_CATEGORY_NAME_MAX}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Button type="submit" disabled={patch.isPending}>
            저장
          </Button>
        </form>
      ) : (
        <div className="flex items-center gap-2">
          {/* 표의 분류 칸에 칠해지는 모습 그대로 보여 준다 */}
          <span className="min-w-0 flex-1">
            <span
              className="inline-block max-w-full truncate rounded-md px-2 py-0.5 align-middle font-medium"
              style={categoryTint(category)}
            >
              {category.name}
            </span>
          </span>
          {category.system ? (
            // 고정 분류 (원리금): 이름을 바꾸거나 숨길 수 없다 (2026-11-26, 사용자가 정함). 색은 정할 수 있다
            <Badge variant="outline" title="이름을 바꾸거나 숨길 수 없는 분류입니다">
              <Lock aria-hidden="true" />
              고정
            </Badge>
          ) : (
            <>
              <Button
                size="icon"
                variant="ghost"
                aria-label={`${category.name} 이름 바꾸기`}
                onClick={() => {
                  setName(category.name);
                  setRenaming(true);
                }}
              >
                <Pencil />
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={patch.isPending}
                onClick={() => patch.mutate({ archived: true })}
              >
                숨기기
              </Button>
            </>
          )}
        </div>
      )}
      <CategoryColor
        category={category}
        disabled={patch.isPending}
        onSave={(color) => patch.mutate({ color })}
      />
      {patch.error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(patch.error)}
        </p>
      )}
    </li>
  );
}

function AddCategory({ kind }: { kind: LedgerKind }) {
  const refresh = useRefresh();
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: () => api.ledger.createCategory({ kind, name: name.trim() }),
    onSuccess: () => {
      setName("");
      return refresh();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) create.mutate();
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex gap-2">
        <Input
          aria-label={`새 ${KIND_LABEL[kind]} 분류 이름`}
          placeholder={`새 ${KIND_LABEL[kind]} 분류`}
          maxLength={LEDGER_CATEGORY_NAME_MAX}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit" disabled={create.isPending || !name.trim()}>
          {create.isPending && <Loader2 className="animate-spin" />}
          추가
        </Button>
      </div>
      {create.error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(create.error)}
        </p>
      )}
    </form>
  );
}

/**
 * 가계부 설정. 가계부 화면의 톱니바퀴로 들어온다.
 * 지금은 분류 편집이 있다: 표의 "분류" 열에서 고르는 항목들과 그 색. 가족이 함께 쓰므로 누구나 고칠 수 있다.
 * 가계부에 설정이 더 생기면 이 화면에 구역을 더한다.
 */
/**
 * 결제수단 프리셋: 여기에 등록해 두면 표의 결제수단 칸에서 고를 수 있다 (2026-11-24, 사용자가 정함).
 * 분류처럼 가족이 함께 쓴다. 빼도 그 결제수단으로 적어 둔 줄은 그대로다 (줄에는 글로 적혀 있다)
 */
/** 초기화할 수 있는 항목: 이름과, 고르면 지워지는 것 */
type ResetChoice = { item: LedgerResetItem; label: string; detail: string };

/**
 * 초기화의 두 가지. 지울 항목은 창에서 고른다 (2026-11-26, 사용자가 정함: 어떤 항목을 초기화할지 고른다).
 * 처음에 골라 둔 것(defaults)은 항목을 고르기 전과 같은 범위다
 */
const RESETS: Record<
  LedgerResetScope,
  { name: string; title: string; choices: ResetChoice[]; defaults: LedgerResetItem[]; done: string }
> = {
  mine: {
    name: "내 가계부 초기화",
    title: "내 가계부를 초기화할까요?",
    choices: [
      { item: "tables", label: "표와 줄", detail: "내가 만든 표와 그 안의 줄 전부 (모든 달)" },
      { item: "loans", label: "대출", detail: "내 대출 카드와 납입 · 중도상환 내역" },
      { item: "assets", label: "자산", detail: "내 자산" },
    ],
    defaults: ["tables"],
    done: "내 가계부를 초기화했습니다",
  },
  all: {
    name: "가족 전체 초기화",
    title: "가족 전체의 가계부를 초기화할까요?",
    choices: [
      { item: "tables", label: "표와 줄", detail: "모든 구성원의 표와 그 안의 줄 전부 (모든 달)" },
      { item: "loans", label: "대출", detail: "모든 구성원의 대출 카드와 납입 · 중도상환 내역" },
      { item: "assets", label: "자산", detail: "모든 구성원의 자산" },
      {
        item: "settings",
        label: "분류와 결제수단",
        detail: "처음 설치했을 때의 목록으로 돌아갑니다. 표를 남기면 줄에 고른 분류는 비워집니다",
      },
    ],
    defaults: ["tables", "settings"],
    done: "가족 전체의 가계부를 초기화했습니다",
  },
};

/**
 * 초기화를 묻는 창. 되돌릴 수 없는 일이라, "초기화"라고 손으로 적어야 단추가 켜진다 (2026-11-26, 사용자가 정함).
 * ReUI 에는 말을 적어 확인하는 예제가 없어, 되돌릴 수 없는 일을 묻는 예제 "Destructive Delete" (c-alert-dialog-5) 의
 * AlertDialog 에 적는 칸(shadcn 의 Label 과 Input)을 더했다. 하는 동안에는 닫을 수 없고, 실패하면 창 안에 알린다
 */
function ResetDialog({ scope, onClose }: { scope: LedgerResetScope; onClose: () => void }) {
  const qc = useQueryClient();
  const [word, setWord] = useState("");
  const info = RESETS[scope];
  // 자산은 관리자에게만 보여(2026-11-26, 사용자가 정함) 구성원에게는 자산 항목이 없다
  const admin = useIsAdmin();
  const [items, setItems] = useState<LedgerResetItem[]>(info.defaults);
  // 항목을 하나 이상 고르고 '초기화'라고 적어야 단추가 켜진다
  const ready = word.trim() === LEDGER_RESET_WORD && items.length > 0;
  const run = useMutation({
    mutationFn: () => api.ledger.reset(scope, LEDGER_RESET_WORD, items),
    onSuccess: async () => {
      // 가계부의 모든 조회를 다시 받는다 (표, 통합 가계부, 통계, 분류, 결제수단, 대출, 자산, 자동 완성)
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["ledger"] }),
        qc.invalidateQueries({ queryKey: ["ledger-autocomplete"] }),
      ]);
      toast.success(info.done);
      onClose();
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (ready && !run.isPending) run.mutate();
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && !run.isPending && onClose()}>
      <AlertDialogContent>
        <form onSubmit={submit} className="contents">
          <AlertDialogHeader>
            <AlertDialogTitle>{info.title}</AlertDialogTitle>
            <AlertDialogDescription className="text-destructive font-medium break-keep">
              고른 항목을 지웁니다. 지운 것은 되돌릴 수 없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {/* 지울 항목 (shadcn 의 Checkbox 와 Label. 표 병합 창의 옵션과 같은 구성) */}
          <fieldset className="flex flex-col gap-3" disabled={run.isPending}>
            <legend className="mb-2 text-sm font-medium">초기화할 항목</legend>
            {info.choices.filter((c) => admin || c.item !== "assets").map((c) => (
              <div key={c.item} className="flex items-start gap-2">
                <Checkbox
                  id={`ledger-reset-${c.item}`}
                  className="mt-0.5"
                  checked={items.includes(c.item)}
                  onCheckedChange={(checked) =>
                    setItems((had) =>
                      checked === true ? [...had, c.item] : had.filter((x) => x !== c.item),
                    )
                  }
                />
                <Label htmlFor={`ledger-reset-${c.item}`} className="flex flex-col items-start gap-0.5 font-normal">
                  <span className="font-medium">{c.label}</span>
                  <span className="text-muted-foreground text-xs break-keep">{c.detail}</span>
                </Label>
              </div>
            ))}
          </fieldset>
          <div className="flex flex-col gap-2">
            <Label htmlFor="ledger-reset-word">
              {/* 적어야 하는 말은 붉은색으로 (2026-11-26, 사용자가 정함) */}
              계속하려면 <span className="text-destructive font-semibold">{LEDGER_RESET_WORD}</span> 라고
              적으세요
            </Label>
            <Input
              id="ledger-reset-word"
              autoComplete="off"
              autoFocus
              placeholder={LEDGER_RESET_WORD}
              value={word}
              disabled={run.isPending}
              onChange={(e) => setWord(e.target.value)}
            />
          </div>
          {run.error && (
            <p role="alert" className="text-destructive text-sm">
              {errorMessage(run.error)}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={run.isPending}>취소</AlertDialogCancel>
            <Button type="submit" variant="destructive" disabled={!ready || run.isPending}>
              {run.isPending && <Loader2 className="animate-spin" />}
              초기화
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * 초기화 (2026-11-26, 사용자가 정함): 내 가계부만 지우는 것은 누구나, 가족 전체를 처음으로 되돌리는 것은 관리자만 한다.
 * 무엇을 지울지는 누른 뒤의 창에서 고른다 (같은 날 사용자가 정함)
 */
function ResetSection() {
  const { user } = useAuth();
  const [scope, setScope] = useState<LedgerResetScope | null>(null);
  const scopes: LedgerResetScope[] = user?.role === "admin" ? ["mine", "all"] : ["mine"];
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">초기화</h2>
      <Panel as="ul" flush className="flex flex-col divide-y">
        {scopes.map((s) => (
          <li key={s} className="flex items-center gap-2 py-2 pr-2 pl-4">
            <span className="min-w-0 flex-1 truncate">{RESETS[s].name}</span>
            <Button variant="destructive" size="sm" onClick={() => setScope(s)}>
              초기화
            </Button>
          </li>
        ))}
      </Panel>
      {scope && <ResetDialog scope={scope} onClose={() => setScope(null)} />}
    </section>
  );
}

function Methods() {
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ["ledger", "methods"], queryFn: api.ledger.methods });
  const [name, setName] = useState("");
  const add = useMutation({
    mutationFn: () => api.ledger.createMethod(name.trim()),
    onSuccess: () => {
      setName("");
      return refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.ledger.deleteMethod(id),
    onSuccess: () => refresh(),
  });
  const error = add.error ?? remove.error;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) add.mutate();
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">결제수단</h2>
      {q.isPending ? (
        <ListSkeleton />
      ) : q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        q.data.length > 0 && (
          <Panel as="ul" flush className="flex flex-col divide-y">
            {q.data.map((m) => (
              <li key={m.id} className="flex items-center gap-2 py-2 pr-2 pl-4">
                <span className="min-w-0 flex-1 truncate">{m.name}</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`${m.name} 빼기`}
                  title="빼기"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(m.id)}
                >
                  <X />
                </Button>
              </li>
            ))}
          </Panel>
        )
      )}
      <form onSubmit={submit} className="flex gap-2">
        <Input
          aria-label="새 결제수단 이름"
          placeholder="새 결제수단 (예: 삼성카드)"
          maxLength={LEDGER_METHOD_NAME_MAX}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit" disabled={add.isPending || !name.trim()}>
          {add.isPending && <Loader2 className="animate-spin" />}
          추가
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(error)}
        </p>
      )}
    </section>
  );
}

export function LedgerSettingsPage() {
  const q = useQuery({ queryKey: ["ledger", "categories"], queryFn: api.ledger.categories });
  const all = q.data ?? [];
  const archived = all.filter((c) => c.archived);

  return (
    <div className="flex flex-col gap-8">
      <PageHeader back={{ to: "/ledger", label: "가계부" }} title="가계부 설정" />

      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">분류</h2>
        <p className="text-muted-foreground text-sm">
          표의 "분류" 열에서 고르는 항목입니다. 가족이 함께 쓰고, 통합 가계부에서 분류별로 모아
          봅니다. 분류마다 색을 정하면 표의 분류 칸이 그 색으로 옅게 칠해집니다.
        </p>
      </div>

      {q.isPending ? (
        <ListSkeleton />
      ) : q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <>
          {(["expense", "income"] as const).map((kind) => (
            <section key={kind} className="flex flex-col gap-3">
              <h3 className="text-muted-foreground text-sm font-medium">{KIND_LABEL[kind]} 분류</h3>
              <Panel as="ul" flush className="flex flex-col divide-y">
                {all
                  .filter((c) => c.kind === kind && !c.archived)
                  .map((c) => (
                    <CategoryRow key={c.id} category={c} />
                  ))}
              </Panel>
              <AddCategory kind={kind} />
            </section>
          ))}
          {archived.length > 0 && (
            <section className="flex flex-col gap-3">
              <h3 className="text-muted-foreground text-sm font-medium">숨긴 분류</h3>
              <p className="text-muted-foreground text-sm">
                새로 고를 수 없고, 이미 그 분류로 적은 줄에는 그대로 남아 있습니다.
              </p>
              <Panel as="ul" flush className="flex flex-col divide-y">
                {archived.map((c) => (
                  <CategoryRow key={c.id} category={c} />
                ))}
              </Panel>
            </section>
          )}
        </>
      )}

      <Methods />
      <ResetSection />
    </div>
  );
}
