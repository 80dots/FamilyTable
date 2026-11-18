import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Loader2, Lock, Pencil, Users } from "lucide-react";
import {
  LEDGER_CATEGORY_NAME_MAX,
  type LedgerCategory,
  type LedgerKind,
  type PatchCategory,
  type Visibility,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/Segmented";

const KIND_LABEL: Record<LedgerKind, string> = { expense: "지출", income: "수입" };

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
        <Button size="sm" variant="outline" disabled={patch.isPending} onClick={() => patch.mutate({ archived: false })}>
          다시 쓰기
        </Button>
      </li>
    );
  }

  return (
    <li className="flex flex-col gap-3 p-4">
      {renaming ? (
        <form onSubmit={submitName} className="flex gap-2">
          <Input
            autoFocus
            aria-label="분류 이름"
            maxLength={LEDGER_CATEGORY_NAME_MAX}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Button type="submit" className="h-10" disabled={patch.isPending}>
            저장
          </Button>
        </form>
      ) : (
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-medium">{category.name}</span>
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
          <Button size="sm" variant="outline" disabled={patch.isPending} onClick={() => patch.mutate({ archived: true })}>
            숨기기
          </Button>
        </div>
      )}
      <span className="text-muted-foreground text-xs">처음 공개 범위</span>
      <Segmented<Visibility>
        className="-mt-1.5"
        label={`${category.name}의 처음 공개 범위`}
        value={category.defaultVisibility}
        onChange={(v) => patch.mutate({ defaultVisibility: v })}
        options={[
          {
            value: "private",
            label: (
              <>
                <Lock /> 비공개
              </>
            ),
          },
          {
            value: "family",
            label: (
              <>
                <Users /> 가족 공개
              </>
            ),
          },
        ]}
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
        <Button type="submit" className="h-10" disabled={create.isPending || !name.trim()}>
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

/** 가계부 분류 관리. 분류는 가족이 함께 쓰므로 누구나 고칠 수 있다 */
export function CategoriesPage() {
  const q = useQuery({ queryKey: ["ledger", "categories"], queryFn: api.ledger.categories });
  const all = q.data ?? [];
  const archived = all.filter((c) => c.archived);

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link
          to="/settings"
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 self-start text-sm"
        >
          <ChevronLeft className="size-4" />
          설정
        </Link>
        <h1 className="text-2xl font-semibold">가계부 분류</h1>
        <p className="text-muted-foreground text-sm">
          분류는 가족이 함께 씁니다. "처음 공개 범위"는 그 분류로 항목을 적을 때 처음 골라져 있는 값이고,
          적을 때마다 바꿀 수 있습니다.
        </p>
      </div>

      {q.isPending ? (
        <Loader2 className="text-muted-foreground size-5 animate-spin" />
      ) : q.isError ? (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(q.error)}
        </p>
      ) : (
        <>
          {(["expense", "income"] as const).map((kind) => (
            <section key={kind} className="flex flex-col gap-3">
              <h2 className="text-muted-foreground text-sm font-medium">{KIND_LABEL[kind]} 분류</h2>
              <ul className="flex flex-col divide-y rounded-xl border">
                {all
                  .filter((c) => c.kind === kind && !c.archived)
                  .map((c) => (
                    <CategoryRow key={c.id} category={c} />
                  ))}
              </ul>
              <AddCategory kind={kind} />
            </section>
          ))}
          {archived.length > 0 && (
            <section className="flex flex-col gap-3">
              <h2 className="text-muted-foreground text-sm font-medium">숨긴 분류</h2>
              <p className="text-muted-foreground text-sm">
                새 항목에는 쓸 수 없고, 이미 적은 항목에는 그대로 남아 있습니다.
              </p>
              <ul className="flex flex-col divide-y rounded-xl border">
                {archived.map((c) => (
                  <CategoryRow key={c.id} category={c} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
