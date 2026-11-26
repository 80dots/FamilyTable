import type { ReactNode } from "react";
import { CircleAlert, Inbox, type LucideIcon } from "lucide-react";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/reui/alert";
import { Frame, FramePanel } from "@/components/reui/frame";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * 자료가 놓이는 자리의 세 가지 상태: 받는 중(ListSkeleton), 비어 있음(EmptyState), 받지 못함(ErrorState).
 * 화면마다 스피너와 점선 상자, 빨간 글을 손으로 적지 않고 이것들을 쓴다.
 */

/** 목록을 받는 중: 진짜 목록과 같은 틀에 줄의 뼈대를 보인다 */
export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <Frame aria-busy="true" aria-label="불러오는 중">
      <FramePanel className="flex flex-col gap-4">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="size-10 shrink-0" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-3 w-3/5" />
            </div>
          </div>
        ))}
      </FramePanel>
    </Frame>
  );
}

/** 보여 줄 것이 없다: 짧은 말과, 있으면 첫 일을 시작하는 단추 하나 */
export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
}: {
  icon?: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Empty className="border border-dashed">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

/** 받지 못했다: 그 자리에서 알리고, 다시 해 볼 수 있으면 단추를 둔다 */
export function ErrorState({
  title = "불러오지 못했습니다",
  message,
  onRetry,
  children,
}: {
  title?: ReactNode;
  message?: ReactNode;
  onRetry?: () => void;
  /** 다시 시도 말고 다른 단추를 둘 때 */
  children?: ReactNode;
}) {
  return (
    <Alert variant="destructive">
      <CircleAlert />
      <AlertTitle>{title}</AlertTitle>
      {message && <AlertDescription>{message}</AlertDescription>}
      {(onRetry || children) && (
        <AlertAction>
          {children}
          {onRetry && (
            <Button variant="outline" size="sm" onClick={onRetry}>
              다시 시도
            </Button>
          )}
        </AlertAction>
      )}
    </Alert>
  );
}
