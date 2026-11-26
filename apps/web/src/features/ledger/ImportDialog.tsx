import { useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { CircleAlert, FileSpreadsheet, Link2, Upload } from "lucide-react";
import {
  LEDGER_IMPORT_FILE_MAX_BYTES,
  LEDGER_IMPORT_TABLES_MAX,
  type LedgerCategory,
  type LedgerImportPreview,
  type LedgerImportResult,
  type LedgerImportTable,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { monthLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "@/components/reui/alert";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";

/**
 * Excel 에서 가져오기. 두 걸음이다:
 *  ① Excel 파일을 고르거나 공유 링크(OneDrive)를 넣는다 → 서버가 읽어 파일 안의 표를 모두 알려 준다
 *  ② 가져올 표를 고른다 → 보고 있는 달에, Excel 의 표 하나가 가계부의 표 하나로 만들어진다
 * 가계부에 있는데 Excel 의 표에 없는 열은 비워 둔다.
 *
 * 부품: 파일을 놓는 점선 상자와 링크 칸(shadcn 의 InputGroup, ReUI 의 input-group 예제 "Action Button"),
 * 표의 목록은 줄 전체가 이름표인 테두리 있는 Item 과 Checkbox (시간표의 고르는 목록과 같은 구성).
 * ReUI 의 file-upload 예제들은 여러 파일을 모아 보여 주는 것이라 쓰지 않았다: 파일 하나를 고르면 바로 읽는다.
 */

const ALL_SHEETS = "__all__";

/** 표를 가리키는 열쇠 (목록에서의 순번) */
type Key = number;

function Source({
  yearMonth,
  onRead,
}: {
  yearMonth: string;
  onRead: (preview: LedgerImportPreview) => void;
}) {
  const [url, setUrl] = useState("");
  const [over, setOver] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const read = useMutation({
    mutationFn: (source: File | string) =>
      typeof source === "string"
        ? api.ledger.importLink(yearMonth, source)
        : api.ledger.importFile(yearMonth, source),
    onSuccess: onRead,
  });

  function pickFile(file: File | undefined) {
    if (!file || read.isPending) return;
    if (!/\.xlsx$/i.test(file.name)) {
      setFileError("Excel 파일(.xlsx)만 읽을 수 있습니다. 옛 형식(.xls)은 Excel 에서 .xlsx 로 저장해 주세요.");
      return;
    }
    if (file.size > LEDGER_IMPORT_FILE_MAX_BYTES) {
      setFileError("파일이 너무 큽니다 (10MB 까지).");
      return;
    }
    setFileError(null);
    read.mutate(file);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    pickFile(e.dataTransfer.files[0]);
  }

  function submitLink(e: FormEvent) {
    e.preventDefault();
    const value = url.trim();
    if (!value || read.isPending) return;
    setFileError(null);
    read.mutate(value);
  }

  const error = fileError ?? (read.error ? errorMessage(read.error) : null);

  return (
    <FieldGroup>
      <div
        className={cn(
          "flex flex-col items-center gap-3 rounded-xl border border-dashed px-4 py-6 text-center transition-colors",
          over && "border-primary bg-accent/40",
        )}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <FileSpreadsheet className="text-muted-foreground size-8" aria-hidden="true" />
        <p className="text-muted-foreground text-sm">
          Excel 파일(.xlsx)을 여기에 놓거나 골라 주세요.
        </p>
        <Button type="button" disabled={read.isPending} onClick={() => inputRef.current?.click()}>
          {read.isPending && typeof read.variables !== "string" ? <Spinner /> : <Upload />}
          파일 고르기
        </Button>
        <input
          ref={inputRef}
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="sr-only"
          tabIndex={-1}
          aria-label="Excel 파일"
          onChange={(e) => {
            pickFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>

      <form onSubmit={submitLink}>
        <Field>
          <FieldLabel htmlFor="import-link">또는 공유 링크</FieldLabel>
          <InputGroup>
            <InputGroupAddon>
              <Link2 />
            </InputGroupAddon>
            <InputGroupInput
              id="import-link"
              type="url"
              inputMode="url"
              autoComplete="off"
              maxLength={1000}
              placeholder="https://1drv.ms/x/…"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                type="submit"
                variant="secondary"
                disabled={!url.trim() || read.isPending}
              >
                {read.isPending && typeof read.variables === "string" && <Spinner />}
                읽기
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
          <FieldDescription>
            OneDrive 에서 "링크가 있는 모든 사용자"로 공유한 Excel 파일의 링크를 받습니다. 다른 곳의
            파일은 내려받아 위에서 골라 주세요.
          </FieldDescription>
        </Field>
      </form>

      {read.isPending && (
        <p role="status" className="text-muted-foreground text-sm">
          파일을 읽는 중입니다.
        </p>
      )}
      {error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </FieldGroup>
  );
}

/** 그 표에 적힌 분류 가운데 가계부에 없는 이름들 */
function missingCategories(table: LedgerImportTable, known: Set<string>): string[] {
  const hasKind = table.columns.includes("kind");
  const out = new Set<string>();
  for (const r of table.rows) {
    if (!r.category) continue;
    const kind = (hasKind ? r.kind : null) ?? table.defaultKind;
    if (!known.has(`${kind}:${r.category.toLowerCase()}`)) out.add(r.category);
  }
  return [...out];
}

function Picker({
  preview,
  yearMonth,
  categories,
  onBack,
  onDone,
}: {
  preview: LedgerImportPreview;
  yearMonth: string;
  categories: LedgerCategory[];
  onBack: () => void;
  onDone: (result: LedgerImportResult) => void;
}) {
  const tables = preview.tables;
  const sheets = useMemo(() => {
    const count = new Map<string, number>();
    for (const t of tables) count.set(t.sheet, (count.get(t.sheet) ?? 0) + 1);
    return [...count].map(([name, n]) => ({ name, count: n }));
  }, [tables]);
  // 처음에는 보고 있는 달의 시트를 보여 준다 ("11월"). 없으면 첫 시트
  const [sheet, setSheet] = useState(() => {
    const month = `${Number(yearMonth.slice(5))}월`;
    return (
      sheets.find((s) => s.name.replace(/\s/g, "") === month)?.name ??
      (sheets.length === 1 ? sheets[0]!.name : (sheets[0]?.name ?? ALL_SHEETS))
    );
  });
  const [picked, setPicked] = useState<ReadonlySet<Key>>(() => new Set());
  const [createCategories, setCreateCategories] = useState(true);
  const shown = tables
    .map((table, key) => ({ table, key }))
    .filter((x) => sheet === ALL_SHEETS || x.table.sheet === sheet);
  const allShown = shown.length > 0 && shown.every((x) => picked.has(x.key));
  const chosen = tables.filter((_t, key) => picked.has(key));
  const rowCount = chosen.reduce((sum, t) => sum + t.rows.length, 0);
  const tooMany = chosen.length > LEDGER_IMPORT_TABLES_MAX;

  const known = useMemo(
    () => new Set(categories.map((c) => `${c.kind}:${c.name.toLowerCase()}`)),
    [categories],
  );
  const missing = useMemo(
    () => [...new Set(chosen.flatMap((t) => missingCategories(t, known)))],
    // 고른 표가 바뀔 때만 다시 센다
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [picked, known],
  );

  const run = useMutation({
    mutationFn: () =>
      api.ledger.importTables({
        yearMonth,
        createCategories,
        tables: chosen.map(({ name, columns, defaultKind, rows }) => ({
          name,
          columns,
          defaultKind,
          rows,
        })),
      }),
    onSuccess: onDone,
  });

  function toggle(key: Key, on: boolean) {
    setPicked((old) => {
      const next = new Set(old);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function toggleShown(on: boolean) {
    setPicked((old) => {
      const next = new Set(old);
      for (const x of shown) {
        if (on) next.add(x.key);
        else next.delete(x.key);
      }
      return next;
    });
  }

  if (tables.length === 0)
    return (
      <div className="flex flex-col gap-4">
        <Alert variant="warning">
          <CircleAlert />
          <AlertDescription>
            이 파일에서 가계부로 가져올 표를 찾지 못했습니다. 금액이 적힌 표가 있는지 확인해 주세요.
          </AlertDescription>
        </Alert>
        <Button variant="outline" className="self-start" onClick={onBack}>
          다른 파일 고르기
        </Button>
      </div>
    );

  return (
    <div className="flex min-h-0 flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field className="min-w-40 flex-1">
          <FieldLabel htmlFor="import-sheet">시트</FieldLabel>
          <NativeSelect id="import-sheet" value={sheet} onChange={(e) => setSheet(e.target.value)}>
            {sheets.length > 1 && (
              <NativeSelectOption value={ALL_SHEETS}>모든 시트 ({tables.length})</NativeSelectOption>
            )}
            {sheets.map((s) => (
              <NativeSelectOption key={s.name} value={s.name}>
                {s.name} ({s.count})
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <label className="flex h-9 cursor-pointer items-center gap-2 text-sm">
          <Checkbox checked={allShown} onCheckedChange={(v) => toggleShown(v === true)} />
          보이는 표 모두 고르기
        </label>
      </div>

      <ItemGroup className="max-h-[45dvh] gap-2 overflow-y-auto pr-1">
        {shown.map(({ table, key }) => (
          <Item key={key} asChild variant="outline" size="sm" className="cursor-pointer">
            <label>
              <Checkbox
                aria-label={`${table.name} 가져오기`}
                checked={picked.has(key)}
                onCheckedChange={(v) => toggle(key, v === true)}
              />
              <ItemContent className="min-w-0">
                <ItemTitle className="w-full">
                  <span className="truncate">{table.name}</span>
                  <Badge variant="secondary">{table.rows.length}줄</Badge>
                  {sheet === ALL_SHEETS && <Badge variant="outline">{table.sheet}</Badge>}
                </ItemTitle>
                <ItemDescription className="line-clamp-1 text-xs">
                  {table.headers.join(" · ") || "머리글 없음"}
                </ItemDescription>
              </ItemContent>
            </label>
          </Item>
        ))}
      </ItemGroup>

      {missing.length > 0 && (
        <label className="flex cursor-pointer items-start gap-2 text-sm">
          <Checkbox
            className="mt-0.5"
            checked={createCategories}
            onCheckedChange={(v) => setCreateCategories(v === true)}
          />
          <span className="min-w-0">
            가계부에 없는 분류 {missing.length}개를 새로 만든다
            <span className="text-muted-foreground block text-xs">
              {missing.slice(0, 12).join(", ")}
              {missing.length > 12 && " …"} · 끄면 그 줄의 분류 칸을 비워 둡니다
            </span>
          </span>
        </label>
      )}

      {tooMany && (
        <Alert variant="warning">
          <CircleAlert />
          <AlertDescription>
            한 번에 {LEDGER_IMPORT_TABLES_MAX}개까지 가져올 수 있습니다. 나눠서 가져와 주세요.
          </AlertDescription>
        </Alert>
      )}
      {run.error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{errorMessage(run.error)}</AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" disabled={run.isPending} onClick={onBack}>
          다른 파일
        </Button>
        <p className="text-muted-foreground min-w-0 flex-1 text-right text-sm">
          {chosen.length > 0
            ? `표 ${chosen.length}개 · ${rowCount}줄을 ${monthLabel(yearMonth)}에`
            : "가져올 표를 고르세요"}
        </p>
        <Button
          disabled={chosen.length === 0 || tooMany || run.isPending}
          onClick={() => run.mutate()}
        >
          {run.isPending && <Spinner />}
          가져오기
        </Button>
      </div>
    </div>
  );
}

export function ImportDialog({
  open,
  yearMonth,
  categories,
  onClose,
  onImported,
}: {
  open: boolean;
  yearMonth: string;
  categories: LedgerCategory[];
  onClose: () => void;
  /** 표를 만들었다 */
  onImported: (result: LedgerImportResult) => void;
}) {
  const [preview, setPreview] = useState<LedgerImportPreview | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        setPreview(null);
        onClose();
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Excel 에서 가져오기</DialogTitle>
          <DialogDescription>
            {preview
              ? `파일에서 표 ${preview.tables.length}개를 찾았습니다. 고른 표를 ${monthLabel(yearMonth)} 가계부에 만듭니다.`
              : `Excel 의 표 하나가 가계부의 표 하나가 됩니다. ${monthLabel(yearMonth)} 가계부에 만듭니다.`}
          </DialogDescription>
        </DialogHeader>
        {open &&
          (preview ? (
            <Picker
              preview={preview}
              yearMonth={yearMonth}
              categories={categories}
              onBack={() => setPreview(null)}
              onDone={(result) => {
                setPreview(null);
                onImported(result);
              }}
            />
          ) : (
            <Source yearMonth={yearMonth} onRead={setPreview} />
          ))}
      </DialogContent>
    </Dialog>
  );
}
