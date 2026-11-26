import type { ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { errorMessage } from "@/lib/api";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/**
 * 되돌릴 수 없는 일(지우기)을 하기 전에 묻는 창. 화면마다 "지울까요?" 줄이나 Dialog 를 따로 만들지 않고 이것을 쓴다.
 * 하는 동안에는 닫을 수 없고, 끝나면 닫힌다. 실패하면 창 안에 알린다.
 */
export function ConfirmDialog({
  title,
  description,
  action,
  destructive = true,
  onConfirm,
  onClose,
}: {
  title: ReactNode;
  description: ReactNode;
  /** 하겠다는 단추의 글: "지우기" */
  action: string;
  destructive?: boolean;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}) {
  const run = useMutation({ mutationFn: onConfirm, onSuccess: onClose });
  return (
    <AlertDialog open onOpenChange={(open) => !open && !run.isPending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {run.error && (
          <p role="alert" className="text-destructive text-sm">
            {errorMessage(run.error)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={run.isPending}>취소</AlertDialogCancel>
          <AlertDialogAction
            variant={destructive ? "destructive" : "default"}
            disabled={run.isPending}
            onClick={(e) => {
              // 끝난 뒤에 닫는다 (누르자마자 닫히면 실패를 알릴 곳이 없다)
              e.preventDefault();
              run.mutate();
            }}
          >
            {run.isPending && <Loader2 className="animate-spin" />}
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
