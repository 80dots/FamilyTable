import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Download, EyeOff, FileSpreadsheet, FileText, Images, Info, Sparkles } from "lucide-react";
import {
  LEDGER_COLUMN_LABELS,
  LEDGER_COLUMNS,
  LEDGER_FILL_IMAGES_MAX,
  LEDGER_IMPORT_FILE_MAX_BYTES,
  type LedgerCategory,
  type LedgerColumn,
  type LedgerFillPreview,
  type LedgerFillSource,
  type LedgerImportRow,
  type LedgerTable,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { won } from "@/lib/format";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { prepareFillImages } from "./fillImages";
import { useAiStatus } from "@/hooks/use-status";

/**
 * 표에 가져오기: Excel · CSV · 이미지의 내용을 읽어 이 표의 줄로 넣는다.
 *  ① 표의 "가져오기" 단추에서 종류를 고르고 파일(이미지는 여러 장)을 고른다
 *  ② 서버가 읽는다. Excel · CSV 는 AI 가 어느 열이 가계부의 어느 칸인지 맞추고, 이미지는 AI 가 항목을 하나씩 읽는다
 *  ③ 읽은 줄을 미리 보고, 넣을 줄을 골라 넣는다 (표의 맨 아래에 붙는다)
 * 표에서 가려 둔 열에 해당하는 값도 함께 넣는다 (열은 가려질 뿐이다). 미리 보기에는 가려진 열임을 표시한다.
 *
 * 부품: 단추의 메뉴는 shadcn 의 DropdownMenu (ReUI 의 dropdown-menu 예제들의 "아이콘이 있는 줄" 구성),
 * 미리 보기는 shadcn 의 Table 과 Checkbox (ReUI 의 data-grid 는 고치고 정렬하는 표를 위한 것이라, 읽기만 하는 목록에는 쓰지 않았다),
 * 기다리는 동안은 Empty 와 Spinner, 알릴 말은 ReUI 의 Alert, Excel 안의 표를 고르는 목록은 테두리 있는 Item.
 */

export type FillKind = "xlsx" | "csv" | "image";

/** 가져올 것: 어느 표에, 무엇을 */
export interface FillJob {
  table: LedgerTable;
  kind: FillKind;
  files: File[];
}

const KIND_LABEL: Record<FillKind, string> = { xlsx: "Excel", csv: "CSV", image: "이미지" };

/**
 * 표의 머리에 놓는 "가져오기" 단추. 누르면 Excel · CSV · 이미지 가운데 고르고, 고르면 파일을 고르는 창이 뜬다
 * (이미지는 기기에 저장된 것을 여러 장 고를 수 있다)
 */
export function FillMenu({
  table,
  onPicked,
}: {
  table: LedgerTable;
  onPicked: (job: FillJob) => void;
}) {
  // 이미지는 AI 가 읽는다: 꺼져 있으면 고를 수 없다
  const ai = useAiStatus(60_000);
  const aiOn = ai.data?.enabled ?? false;
  const inputs = {
    xlsx: useRef<HTMLInputElement>(null),
    csv: useRef<HTMLInputElement>(null),
    image: useRef<HTMLInputElement>(null),
  };
  const picked = (kind: FillKind, input: HTMLInputElement) => {
    const files = [...(input.files ?? [])];
    // 같은 파일을 다시 고를 수 있게 비운다
    input.value = "";
    if (files.length > 0) onPicked({ table, kind, files });
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label="가져오기"
            title="파일이나 이미지의 내용을 이 표에 넣습니다"
          >
            <Download className="size-3.5" />
            {/* 휴대폰에서는 그림만: 표의 이름이 놓일 자리를 남긴다 */}
            <span className="hidden sm:inline">가져오기</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52">
          <DropdownMenuGroup>
            <DropdownMenuLabel>이 표에 가져오기</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => inputs.xlsx.current?.click()}>
              <FileSpreadsheet aria-hidden="true" />
              Excel
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => inputs.csv.current?.click()}>
              <FileText aria-hidden="true" />
              CSV
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!aiOn} onSelect={() => inputs.image.current?.click()}>
              <Images aria-hidden="true" />
              이미지
              {!aiOn && <span className="text-muted-foreground ml-auto text-xs">AI 필요</span>}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <input
        ref={inputs.xlsx}
        type="file"
        hidden
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={(e) => picked("xlsx", e.currentTarget)}
      />
      <input
        ref={inputs.csv}
        type="file"
        hidden
        accept=".csv,.tsv,.txt,text/csv,text/plain"
        onChange={(e) => picked("csv", e.currentTarget)}
      />
      {/* capture 를 두지 않는다: 카메라가 아니라 저장된 이미지를 고른다. 여러 장을 고를 수 있다 */}
      <input
        ref={inputs.image}
        type="file"
        hidden
        multiple
        accept="image/*"
        onChange={(e) => picked("image", e.currentTarget)}
      />
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// 읽기
// ---------------------------------------------------------------------------------------------

async function analyze(job: FillJob, source?: number): Promise<LedgerFillPreview> {
  if (job.kind === "image") {
    if (job.files.length > LEDGER_FILL_IMAGES_MAX)
      throw new Error(`이미지는 한 번에 ${LEDGER_FILL_IMAGES_MAX}장까지 읽습니다`);
    return api.ledger.fillImages(job.table.id, await prepareFillImages(job.files));
  }
  const file = job.files[0]!;
  if (file.size > LEDGER_IMPORT_FILE_MAX_BYTES)
    throw new Error(`파일이 너무 큽니다 (${Math.round(LEDGER_IMPORT_FILE_MAX_BYTES / 1024 / 1024)}MB 까지)`);
  return api.ledger.fillFile(job.table.id, job.kind, file, source);
}

/** 고른 이미지들의 작은 그림 */
function Thumbs({ files }: { files: File[] }) {
  const urls = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);
  return (
    <ul className="flex flex-wrap justify-center gap-2" aria-label={`고른 이미지 ${files.length}장`}>
      {urls.map((url, i) => (
        <li key={url} className="bg-muted size-16 overflow-hidden rounded-md border">
          <img src={url} alt={`이미지 ${i + 1}`} className="size-full object-cover" />
        </li>
      ))}
    </ul>
  );
}

function Waiting({ job }: { job: FillJob }) {
  const image = job.kind === "image";
  return (
    <Empty className="border-0 py-6">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Spinner />
        </EmptyMedia>
        <EmptyTitle>{image ? `이미지 ${job.files.length}장을 읽는 중입니다` : "파일을 읽는 중입니다"}</EmptyTitle>
        <EmptyDescription>
          {image
            ? "AI 가 항목을 하나씩 읽습니다. 몇 분 걸릴 수 있습니다."
            : "AI 가 어느 열이 가계부의 어느 칸인지 맞춥니다. 수십 초가 걸릴 수 있습니다."}
        </EmptyDescription>
      </EmptyHeader>
      {image && <Thumbs files={job.files} />}
    </Empty>
  );
}

/** Excel 파일 안에 표(시트)가 여럿일 때: 하나를 고른다 */
function Sources({
  sources,
  onPick,
}: {
  sources: LedgerFillSource[];
  onPick: (index: number) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground text-sm">
        파일에 표가 {sources.length}개 있습니다. 이 표에 넣을 것을 하나 고르세요.
      </p>
      <ItemGroup className="max-h-[50dvh] gap-2 overflow-y-auto">
        {sources.map((s) => (
          <Item key={s.index} variant="outline" size="sm" asChild>
            <button type="button" className="text-start" onClick={() => onPick(s.index)}>
              <ItemContent className="min-w-0">
                <ItemTitle className="w-full">
                  <span className="truncate">{s.name || s.sheet || `표 ${s.index + 1}`}</span>
                  <Badge variant="outline" className="ml-auto shrink-0">
                    {s.rows}줄
                  </Badge>
                </ItemTitle>
                <ItemDescription className="truncate">
                  {[s.name && s.sheet, s.headers.join(" · ")].filter(Boolean).join(" — ") || "머리글 없음"}
                </ItemDescription>
              </ItemContent>
            </button>
          </Item>
        ))}
      </ItemGroup>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 미리 보기
// ---------------------------------------------------------------------------------------------

const KIND_WORD = { expense: "지출", income: "수입" } as const;

/** 미리 보기의 한 칸에 적을 글 */
function cellText(row: LedgerImportRow, column: LedgerColumn): string {
  switch (column) {
    case "date":
      return row.date ? `${Number(row.date.slice(8))}일` : "";
    case "kind":
      return row.kind ? KIND_WORD[row.kind] : "";
    case "amount":
      return row.amount === null ? "" : won(row.amount);
    case "fixed":
      return row.fixed ? "고정" : "";
    default:
      return row[column];
  }
}

const HAS: Record<LedgerColumn, (r: LedgerImportRow) => boolean> = {
  date: (r) => r.date !== null,
  name: (r) => r.name !== "",
  memo: (r) => r.memo !== "",
  kind: (r) => r.kind !== null,
  category: (r) => r.category !== "",
  method: (r) => r.method !== "",
  amount: (r) => r.amount !== null,
  fixed: (r) => r.fixed,
};

function Preview({
  job,
  preview,
  categories,
  onAnother,
  onDone,
}: {
  job: FillJob;
  preview: LedgerFillPreview;
  categories: LedgerCategory[];
  /** Excel 안의 다른 표를 고르러 돌아간다 (표가 여럿일 때만) */
  onAnother?: () => void;
  onDone: (rows: number) => void;
}) {
  const { table } = job;
  const { rows } = preview;
  // 처음에는 모두 고른다
  const [picked, setPicked] = useState<Set<number>>(() => new Set(rows.map((_, i) => i)));
  // 가계부에 없는 분류는 묻고 만든다 (처음에는 만들지 않는다: 그 칸은 비워 둔다)
  const [createCategories, setCreateCategories] = useState(false);

  // 값이 하나라도 있는 열만 보인다. 표에서 가려 둔 열이면 그렇다고 표시한다
  const columns = LEDGER_COLUMNS.filter((c) => rows.some(HAS[c]));
  const hidden = columns.filter((c) => !table.columns.includes(c));
  const chosen = rows.filter((_, i) => picked.has(i));
  // 고른 줄의 합: 지출과 수입을 따로 (구분을 모르는 줄은 표의 종류)
  const sums = { expense: 0, income: 0 };
  for (const r of chosen) sums[r.kind ?? table.defaultKind] += r.amount ?? 0;

  // 가계부에 없는 분류 (줄의 구분에 맞는 종류에서 찾는다)
  const missing = useMemo(() => {
    const known = new Set(categories.map((c) => `${c.kind}:${c.name.toLowerCase()}`));
    const out = new Set<string>();
    for (const r of chosen)
      if (r.category && !known.has(`${r.kind ?? table.defaultKind}:${r.category.toLowerCase()}`))
        out.add(r.category);
    return [...out];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked, categories]);

  const run = useMutation({
    mutationFn: () => api.ledger.fillRows(table.id, { rows: chosen, createCategories }),
    onSuccess: (result) => onDone(result.rows),
  });

  const all = picked.size === rows.length;
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3">
      {preview.notes.length > 0 && (
        <Alert variant="info">
          <Info />
          <AlertDescription>
            <ul className="flex flex-col gap-1">
              {preview.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">
          {rows.length}줄 가운데 {chosen.length}줄
        </span>
        <span className="text-muted-foreground">
          {(["expense", "income"] as const)
            .filter((k) => sums[k] > 0 || k === table.defaultKind)
            .map((k) => `${KIND_WORD[k]} ${won(sums[k])}`)
            .join(" · ")}
        </span>
        {preview.ai && (
          <Badge variant="outline" className="gap-1">
            <Sparkles className="size-3" />
            AI 가 맞춤
          </Badge>
        )}
      </div>

      <div className="max-h-[45dvh] overflow-auto rounded-md border">
        <Table>
          <TableHeader className="bg-muted/60 sticky top-0 z-10">
            <TableRow>
              <TableHead className="w-9">
                <Checkbox
                  aria-label="모두 고르기"
                  checked={all ? true : picked.size === 0 ? false : "indeterminate"}
                  onCheckedChange={(on) => setPicked(on === true ? new Set(rows.map((_, i) => i)) : new Set())}
                />
              </TableHead>
              {columns.map((c) => (
                <TableHead key={c} className={cn("whitespace-nowrap", c === "amount" && "text-end")}>
                  <span className="inline-flex items-center gap-1">
                    {LEDGER_COLUMN_LABELS[c]}
                    {hidden.includes(c) && (
                      <EyeOff
                        className="text-muted-foreground size-3"
                        aria-label="이 표에서 가려 둔 열"
                      />
                    )}
                  </span>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, i) => (
              <TableRow key={i} data-state={picked.has(i) ? "selected" : undefined}>
                <TableCell>
                  <Checkbox
                    aria-label={`${i + 1}번째 줄 고르기`}
                    checked={picked.has(i)}
                    onCheckedChange={(on) =>
                      setPicked((old) => {
                        const next = new Set(old);
                        if (on === true) next.add(i);
                        else next.delete(i);
                        return next;
                      })
                    }
                  />
                </TableCell>
                {columns.map((c) => (
                  <TableCell
                    key={c}
                    className={cn(
                      "max-w-48 truncate",
                      c === "amount" && "text-end tabular-nums",
                      c === "date" && "whitespace-nowrap",
                    )}
                  >
                    {cellText(row, c)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {hidden.length > 0 && (
        <p className="text-muted-foreground flex items-start gap-1.5 text-sm">
          <EyeOff className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            {hidden.map((c) => LEDGER_COLUMN_LABELS[c]).join(" · ")} 열은 이 표에서 가려져 있습니다. 값은 함께
            넣어 두므로, 표 속성에서 항목을 켜면 보입니다.
          </span>
        </p>
      )}

      {missing.length > 0 && (
        <Field orientation="horizontal">
          <Checkbox
            id="fill-create-categories"
            checked={createCategories}
            onCheckedChange={(on) => setCreateCategories(on === true)}
          />
          <FieldLabel htmlFor="fill-create-categories" className="font-normal">
            가계부에 없는 분류 {missing.length}개를 새로 만든다 ({missing.slice(0, 4).join(", ")}
            {missing.length > 4 ? " …" : ""})
          </FieldLabel>
        </Field>
      )}

      {run.error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{errorMessage(run.error)}</AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        {onAnother && (
          <Button variant="ghost" className="mr-auto" disabled={run.isPending} onClick={onAnother}>
            다른 표 고르기
          </Button>
        )}
        <Button disabled={chosen.length === 0 || run.isPending} onClick={() => run.mutate()}>
          {run.isPending && <Spinner />}
          {chosen.length}줄 넣기
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 창
// ---------------------------------------------------------------------------------------------

function Body({
  job,
  categories,
  onClose,
}: {
  job: FillJob;
  categories: LedgerCategory[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const read = useMutation({ mutationFn: (source?: number) => analyze(job, source) });
  const { mutate } = read;
  // 창이 뜨면 바로 읽는다 (한 번만: 개발 모드에서 효과가 두 번 돌아도 AI 에게 두 번 묻지 않는다)
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    mutate(undefined);
  }, [mutate]);
  // Excel 안의 표들 (다른 표를 고르러 돌아갈 때 쓴다)
  const [sources, setSources] = useState<LedgerFillSource[]>([]);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => {
    if (read.data && read.data.sources.length > 1) setSources(read.data.sources);
  }, [read.data]);

  if (read.isPending || read.isIdle) return <Waiting job={job} />;
  if (read.isError)
    return (
      <div className="flex flex-col gap-4">
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{errorMessage(read.error)}</AlertDescription>
        </Alert>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            닫기
          </Button>
          <Button onClick={() => read.mutate(undefined)}>다시 읽기</Button>
        </div>
      </div>
    );
  const preview = read.data;
  const pick = (index: number) => {
    setChoosing(false);
    read.mutate(index);
  };
  // Excel 안에 표가 여럿이면 먼저 하나를 고른다 (이미지와 CSV 에는 고를 것이 없다)
  if (choosing || (preview.source === null && preview.sources.length > 1))
    return <Sources sources={sources.length > 0 ? sources : preview.sources} onPick={pick} />;
  if (preview.rows.length === 0)
    return (
      <div className="flex flex-col gap-4">
        <Alert variant="warning">
          <CircleAlert />
          <AlertDescription>
            <ul className="flex flex-col gap-1">
              <li>이 표에 넣을 줄이 없습니다.</li>
              {preview.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
        <div className="flex justify-end gap-2">
          {sources.length > 1 && (
            <Button variant="ghost" className="mr-auto" onClick={() => setChoosing(true)}>
              다른 표 고르기
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            닫기
          </Button>
        </div>
      </div>
    );
  return (
    <Preview
      // 다른 표를 읽으면 고른 줄을 처음부터 다시 센다
      key={preview.source ?? "image"}
      job={job}
      preview={preview}
      categories={categories}
      onAnother={sources.length > 1 ? () => setChoosing(true) : undefined}
      onDone={() => {
        void qc.invalidateQueries({ queryKey: ["ledger"] });
        onClose();
      }}
    />
  );
}

export function FillDialog({
  job,
  categories,
  onClose,
}: {
  /** 가져올 것. null 이면 창을 닫는다 */
  job: FillJob | null;
  categories: LedgerCategory[];
  onClose: () => void;
}) {
  return (
    <Dialog open={job !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {!job ? "가져오기" : job.kind === "image" ? "이미지에서 가져오기" : `${KIND_LABEL[job.kind]} 에서 가져오기`}
          </DialogTitle>
          <DialogDescription>
            {job &&
              `${job.kind === "image" ? `이미지 ${job.files.length}장` : job.files[0]?.name}의 내용을 '${job.table.name}' 표의 아래에 넣습니다.`}
          </DialogDescription>
        </DialogHeader>
        {job && <Body job={job} categories={categories} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}
