import { ConfirmDialog } from "@/components/ConfirmDialog";
import { createContext, useCallback, useContext, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTable, type ColumnDef } from "@tanstack/react-table";
import { Loader2, Lock, Monitor, Smartphone, Trash2, Users } from "lucide-react";
import {
  LEDGER_COLUMN_LABELS,
  LEDGER_COLUMNS,
  LEDGER_DEFAULT_COLUMNS,
  LEDGER_TABLE_NAME_MAX,
  type LedgerColumn,
  type LedgerKind,
  type LedgerTable,
  type Visibility,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { monthLabel } from "@/lib/format";
import {
  DataGrid,
  DataGridContainer,
  dataGridFeatures,
  type DataGridFeatures,
} from "@/components/reui/data-grid/data-grid";
import { DataGridTable } from "@/components/reui/data-grid/data-grid-table";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/Segmented";
import { dropTable, putTable } from "./store";

/** 열려 있는 대화상자가 다루는 것: 새 표이거나 고칠 표 */
export type TableTarget = { mode: "new" } | { mode: "edit"; table: LedgerTable };

/** 열을 보일 화면 */
type Screen = "wide" | "mobile";

/** 열 고르기 표의 줄: 가계부의 열 하나 */
interface ColumnRow {
  id: LedgerColumn;
}
const COLUMN_ROWS: ColumnRow[] = LEDGER_COLUMNS.map((id) => ({ id }));

/**
 * 표의 열을 고른다: 줄마다 가계부의 열 하나, 칸에는 태블릿·PC 와 모바일에서 보일지를 고르는 체크박스.
 * (2026-11-24, 사용자가 정함: 화면마다 보일 열을 따로 정하고, 고르는 화면은 data-grid 같은 표로)
 * ReUI 의 data-grid 다 (예제 "Basic", c-data-grid-1 의 구성: 열 정의의 cell 로 칸을 그리고 DataGridTable 이 표를 그린다.
 * 쪽을 넘기는 것과 정렬은 쓰지 않는다: 여덟 줄이 전부다).
 * 금액 열은 어느 화면에서도 뺄 수 없다 (합계를 낼 수 없다)
 */
interface PickerState {
  shown: Record<Screen, LedgerColumn[]>;
  onToggle: (screen: Screen, column: LedgerColumn) => void;
}
const PickerContext = createContext<PickerState | null>(null);

const SCREEN_TITLE: Record<Screen, string> = { wide: "태블릿 · PC", mobile: "모바일" };

/** 한 칸: 이 열을 그 화면에서 보일지 */
function ScreenCheck({ screen, column }: { screen: Screen; column: LedgerColumn }) {
  const state = useContext(PickerContext);
  if (!state) return null;
  return (
    <span className="flex justify-center">
      <Checkbox
        aria-label={`${LEDGER_COLUMN_LABELS[column]} 항목을 ${SCREEN_TITLE[screen]}에서 표시`}
        checked={state.shown[screen].includes(column)}
        disabled={column === "amount"}
        onCheckedChange={() => state.onToggle(screen, column)}
      />
    </span>
  );
}

const screenColumn = (screen: Screen, Icon: typeof Monitor): ColumnDef<DataGridFeatures, ColumnRow> => ({
  id: screen,
  header: () => (
    <span className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap">
      <Icon className="size-3.5" aria-hidden="true" />
      {SCREEN_TITLE[screen]}
    </span>
  ),
  cell: ({ row }) => <ScreenCheck screen={screen} column={row.original.id} />,
  size: 92,
  meta: { headerClassName: "text-center", cellClassName: "" },
});

/** 열의 정의는 바뀌지 않는다: 고른 것은 PickerContext 로 칸에 전한다 (정의가 바뀌면 칸이 새로 만들어져, 누를 때마다 커서를 잃는다) */
const PICKER_COLUMNS: ColumnDef<DataGridFeatures, ColumnRow>[] = [
  {
    id: "column",
    header: "항목",
    cell: ({ row }) => <span className="font-medium">{LEDGER_COLUMN_LABELS[row.original.id]}</span>,
    size: 96,
    meta: { headerClassName: "", cellClassName: "" },
  },
  screenColumn("wide", Monitor),
  screenColumn("mobile", Smartphone),
];

function ColumnPicker({ shown, onToggle }: PickerState) {
  const state = useMemo(() => ({ shown, onToggle }), [shown, onToggle]);
  const grid = useTable({
    features: dataGridFeatures,
    data: COLUMN_ROWS,
    columns: PICKER_COLUMNS,
    getRowId: (row) => row.id,
    manualPagination: true,
    rowCount: COLUMN_ROWS.length,
  });
  return (
    <PickerContext.Provider value={state}>
      <DataGrid
        table={grid}
        recordCount={COLUMN_ROWS.length}
        tableLayout={{ dense: true, cellBorder: true, headerBackground: true }}
      >
        <DataGridContainer>
          <DataGridTable />
        </DataGridContainer>
      </DataGrid>
    </PickerContext.Provider>
  );
}

function TableForm({
  target,
  yearMonth,
  onDone,
}: {
  target: TableTarget;
  yearMonth: string;
  /** 저장하거나 지웠다. 새로 만든 표가 있으면 넘겨준다 */
  onDone: (created?: LedgerTable) => void;
}) {
  const qc = useQueryClient();
  const editing = target.mode === "edit" ? target.table : null;
  const [name, setName] = useState(editing?.name ?? "");
  // 화면마다 보일 열. 표의 열(columns)은 둘을 합친 것이다: 어느 화면에서든 보이는 열
  const [shown, setShown] = useState<Record<Screen, LedgerColumn[]>>({
    wide: editing?.wideColumns ?? LEDGER_DEFAULT_COLUMNS,
    mobile: editing?.mobileColumns ?? LEDGER_DEFAULT_COLUMNS,
  });
  const columns = LEDGER_COLUMNS.filter((c) => shown.wide.includes(c) || shown.mobile.includes(c));
  const [defaultKind, setDefaultKind] = useState<LedgerKind>(editing?.defaultKind ?? "expense");
  const [visibility, setVisibility] = useState<Visibility>(editing?.visibility ?? "private");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        columns,
        wideColumns: shown.wide,
        mobileColumns: shown.mobile,
        defaultKind,
        visibility,
      };
      return editing
        ? api.ledger.updateTable(editing.id, body)
        : api.ledger.createTable({ yearMonth, ...body });
    },
    onSuccess: (table) => {
      putTable(qc, table);
      onDone(editing ? undefined : table);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.ledger.deleteTable(editing!.id),
    onSuccess: () => {
      dropTable(qc, editing!.yearMonth, editing!.id);
      onDone();
    },
  });
  const busy = save.isPending || remove.isPending;
  const error = save.error ?? remove.error;

  // 금액 열은 뺄 수 없다 (합계를 낼 수 없다)
  const toggle = useCallback((screen: Screen, column: LedgerColumn) => {
    if (column === "amount") return;
    setShown((prev) => ({
      ...prev,
      [screen]: prev[screen].includes(column)
        ? prev[screen].filter((c) => c !== column)
        : LEDGER_COLUMNS.filter((c) => prev[screen].includes(c) || c === column),
    }));
  }, []);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) save.mutate();
  }

  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Label htmlFor="table-name">표 이름</Label>
        <Input
          id="table-name"
          autoFocus={!editing}
          autoComplete="off"
          maxLength={LEDGER_TABLE_NAME_MAX}
          placeholder="예: 생활비, 고정 지출, 수입"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      {/* min-w-0: fieldset 은 안의 것보다 좁아지지 않으려 한다. 좁은 화면에서 창을 넓히지 않게 한다 */}
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">표시 항목</legend>
        <ColumnPicker shown={shown} onToggle={toggle} />
        <p className="text-muted-foreground text-xs">
          항목을 표시하지 않더라도 데이터는 삭제되지 않습니다.
        </p>
      </fieldset>

      {/* 기본 구분: '구분' 항목을 어느 화면에서도 표시하지 않을 때에도 늘 고른다 (그때는 이 표의 모든 줄이 이 종류다) */}
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">기본 구분</span>
        <Segmented<LedgerKind>
          label="기본 구분"
          value={defaultKind}
          onChange={setDefaultKind}
          options={[
            { value: "expense", label: "지출" },
            { value: "income", label: "수입" },
          ]}
        />
        <p className="text-muted-foreground text-xs">구분 항목의 기본 설정 값입니다.</p>
      </div>


      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">공개 범위</span>
        <Segmented<Visibility>
          label="공개 범위"
          value={visibility}
          onChange={setVisibility}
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
        <p className="text-muted-foreground text-xs">
          {visibility === "family"
            ? "이 표의 줄이 모두 통합 가계부에 나타나 가족이 봅니다."
            : "나만 봅니다. 통합 가계부에 들어가지 않습니다."}
        </p>
      </div>

      {error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(error)}
        </p>
      )}

      <div className="flex gap-2">
        {editing && (
          <Button
            type="button"
            // 지우는 단추는 붉은색으로 (2026-11-26, 사용자가 정함)
            variant="destructive"
            size="lg"
            aria-label="표 지우기"
            disabled={busy}
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 />
          </Button>
        )}
        <Button type="submit" size="lg" className="flex-1" disabled={busy || !name.trim()}>
          {save.isPending && <Loader2 className="animate-spin" />}
          {editing ? "저장" : "표 만들기"}
        </Button>
      </div>
      {confirmDelete && (
        <ConfirmDialog
          title="표를 지울까요?"
          description={`"${editing?.name}" 표와 그 안의 줄 ${editing?.rows.length}개를 지웁니다. 되돌릴 수 없습니다.`}
          action="지우기"
          onConfirm={() => remove.mutateAsync()}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </form>
  );
}

/** 표를 새로 만들거나 표의 속성(이름 · 표시 항목 · 기본 구분 · 공개 범위)을 고치는 대화상자. target 이 null 이면 닫혀 있다 */
export function TableDialog({
  target,
  yearMonth,
  onClose,
  onCreated,
}: {
  target: TableTarget | null;
  yearMonth: string;
  onClose: () => void;
  onCreated?: (table: LedgerTable) => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{target?.mode === "edit" ? "표 속성" : "표 만들기"}</DialogTitle>
          <DialogDescription>{monthLabel(yearMonth)} 가계부</DialogDescription>
        </DialogHeader>
        {target && (
          <TableForm
            key={target.mode === "edit" ? target.table.id : "new"}
            target={target}
            yearMonth={yearMonth}
            onDone={(created) => {
              if (created) onCreated?.(created);
              onClose();
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
