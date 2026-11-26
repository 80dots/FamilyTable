import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import type { LedgerTable } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { monthKey } from "./store";

/** 어느 쪽으로 합치는가: 고른 표로(지금 표의 줄이 고른 표로 간다), 지금 표로(고른 표의 줄이 지금 표로 온다) */
type Direction = "toOther" | "toCurrent";

/**
 * 표 병합 (2026-11-26, 사용자가 정함): 지금 보고 있는 표를 같은 달의 다른 표와 합친다.
 * 병합할 표를 고르고, 두 단추 가운데 하나로 방향을 정한다: "선택된 표로 병합" / "선택된 표를 현재 표로 병합".
 * "병합된 표 삭제"를 켜면 줄을 내준 표를 지운다 (끄면 그 표는 그대로 남아, 줄이 두 표에 다 있게 된다).
 * 창은 shadcn 의 Dialog, 고르는 것은 Select, 옵션은 Checkbox 다 (ReUI 에 표를 합치는 예제는 없다)
 */
export function MergeDialog({
  table,
  tables,
  onClose,
  onMerged,
}: {
  /** 지금 보고 있는 표 */
  table: LedgerTable;
  /** 그 달의 내 표들 (지금 표도 들어 있다) */
  tables: LedgerTable[];
  onClose: () => void;
  /** 병합을 마쳤다: 줄을 받은 표의 id (그 표를 보여 준다) */
  onMerged: (targetId: string) => void;
}) {
  const qc = useQueryClient();
  const others = tables.filter((t) => t.id !== table.id);
  // 다른 표가 하나뿐이면 그것을 골라 둔다
  const [otherId, setOtherId] = useState(others.length === 1 ? others[0]!.id : "");
  const [removeSource, setRemoveSource] = useState(false);
  const other = others.find((t) => t.id === otherId);

  const merge = useMutation({
    mutationFn: (direction: Direction) =>
      direction === "toOther"
        ? api.ledger.mergeTable(otherId, table.id, removeSource)
        : api.ledger.mergeTable(table.id, otherId, removeSource),
    onSuccess: (view, direction) => {
      qc.setQueryData(monthKey(table.yearMonth), view);
      const target = direction === "toOther" ? other : table;
      toast.success(`"${target?.name ?? ""}" 표로 병합했습니다`);
      onMerged(direction === "toOther" ? otherId : table.id);
      onClose();
    },
  });
  const busy = merge.isPending;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>표 병합</DialogTitle>
          <DialogDescription className="break-keep">
            현재 표: {table.icon && `${table.icon} `}
            {table.name} · 줄 {table.rows.length}개
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2">
          <Label htmlFor="merge-other">병합할 표</Label>
          <Select value={otherId} onValueChange={setOtherId} disabled={busy}>
            <SelectTrigger id="merge-other" className="w-full">
              <SelectValue placeholder="표를 고르세요" />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectGroup>
                {others.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.icon && <span aria-hidden="true">{t.icon}</span>}
                    {t.name}
                    <span className="text-muted-foreground"> · 줄 {t.rows.length}개</span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-2">
          <Checkbox
            id="merge-remove"
            checked={removeSource}
            disabled={busy}
            onCheckedChange={(checked) => setRemoveSource(checked === true)}
          />
          <Label htmlFor="merge-remove" className="font-normal">
            병합된 표 삭제
          </Label>
        </div>

        {merge.error && (
          <p role="alert" className="text-destructive text-sm">
            {errorMessage(merge.error)}
          </p>
        )}

        <div className="flex flex-col gap-2">
          <Button
            size="lg"
            disabled={!other || busy}
            // 지금 표의 줄이 고른 표의 끝에 붙는다
            onClick={() => merge.mutate("toOther")}
          >
            {busy && merge.variables === "toOther" && <Loader2 className="animate-spin" />}
            선택된 표로 병합
          </Button>
          <Button
            size="lg"
            variant="outline"
            disabled={!other || busy}
            // 고른 표의 줄이 지금 표의 끝에 붙는다
            onClick={() => merge.mutate("toCurrent")}
          >
            {busy && merge.variables === "toCurrent" && <Loader2 className="animate-spin" />}
            선택된 표를 현재 표로 병합
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
