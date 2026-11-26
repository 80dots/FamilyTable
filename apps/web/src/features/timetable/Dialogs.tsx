import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { TIMETABLE_TITLE_MAX } from "@famtable/shared";
import { errorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

/** 이름을 적는 작은 창: 새 시간표, 이름 바꾸기, 다른 판 만들기 */
export function TitleDialog({
  title,
  description,
  label,
  initial,
  action,
  onSubmit,
  onClose,
}: {
  title: string;
  description: string;
  /** 칸의 이름 */
  label: string;
  initial: string;
  action: string;
  /** 끝나면 창을 닫는다. 실패하면 창에 알린다 */
  onSubmit: (value: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const save = useMutation({ mutationFn: onSubmit, onSuccess: onClose });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (value.trim()) save.mutate(value.trim());
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field data-invalid={save.isError || undefined}>
            <FieldLabel htmlFor="tt-name">{label}</FieldLabel>
            <Input
              id="tt-name"
              autoComplete="off"
              autoFocus
              maxLength={TIMETABLE_TITLE_MAX}
              aria-invalid={save.isError || undefined}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <FieldError>{save.error ? errorMessage(save.error) : null}</FieldError>
          </Field>
          <Button type="submit" disabled={save.isPending || !value.trim()}>
            {save.isPending && <Spinner />}
            {action}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export { ConfirmDialog } from "@/components/ConfirmDialog";
