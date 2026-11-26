import { useEffect } from "react";
import { useMutation } from "@tanstack/react-query";
import { CircleAlert, Lightbulb, RotateCw, Search } from "lucide-react";
import type { LedgerAdviceItem } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { monthLabel } from "@/lib/format";
import { Alert, AlertAction, AlertDescription } from "@/components/reui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";

/**
 * 가계부 조언: 이 달의 내 가계부를 AI 가 보고, 어디에 많이 썼는지와 어떻게 하면 좋을지를 말해 준다.
 * 창을 열면 바로 묻는다 (답까지 수십 초).
 * 부품: 기다리는 동안은 ReUI 의 spinner 예제 "In Empty State"(c-spinner-5), 조언은 Item 의 목록 (item 예제 c-item-4 의 구성).
 */

function Section({
  title,
  icon: Icon,
  items,
}: {
  title: string;
  icon: typeof Search;
  items: LedgerAdviceItem[];
}) {
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-muted-foreground text-sm font-medium">{title}</h3>
      <ItemGroup className="gap-2">
        {items.map((item, i) => (
          <Item key={i} variant="outline" size="sm" className="items-start">
            <ItemMedia variant="icon">
              <Icon />
            </ItemMedia>
            <ItemContent className="min-w-0">
              {item.title && <ItemTitle>{item.title}</ItemTitle>}
              {item.detail && (
                <ItemDescription className="line-clamp-none text-pretty">
                  {item.detail}
                </ItemDescription>
              )}
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
    </section>
  );
}

export function AdviceDialog({
  open,
  yearMonth,
  onClose,
}: {
  open: boolean;
  yearMonth: string;
  onClose: () => void;
}) {
  const advice = useMutation({ mutationFn: () => api.ledger.advice(yearMonth) });
  const { mutate, reset } = advice;
  // 창을 열 때마다 새로 묻는다 (그 사이에 가계부를 고쳤을 수 있다)
  useEffect(() => {
    if (!open) return;
    reset();
    mutate();
  }, [open, mutate, reset]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>가계부 조언</DialogTitle>
          <DialogDescription>
            {monthLabel(yearMonth)}의 내 가계부를 AI 가 살펴봅니다.
          </DialogDescription>
        </DialogHeader>
        {advice.isPending || advice.isIdle ? (
          <Empty role="status" className="border border-dashed">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Spinner className="size-4" />
              </EmptyMedia>
              <EmptyTitle>가계부를 살펴보는 중입니다</EmptyTitle>
              <EmptyDescription>1분쯤 걸릴 수 있습니다.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : advice.isError ? (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{errorMessage(advice.error)}</AlertDescription>
            <AlertAction>
              <Button variant="outline" size="xs" onClick={() => mutate()}>
                <RotateCw />
                다시
              </Button>
            </AlertAction>
          </Alert>
        ) : (
          <div className="flex flex-col gap-5">
            {advice.data.summary && (
              <p className="text-sm leading-relaxed text-pretty">{advice.data.summary}</p>
            )}
            <Section title="눈에 띄는 점" icon={Search} items={advice.data.findings} />
            <Section title="해 볼 만한 것" icon={Lightbulb} items={advice.data.tips} />
            <p className="text-muted-foreground text-xs">
              AI 가 가계부에 적힌 것만 보고 한 말입니다. 틀릴 수 있으니 참고로만 보세요.
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
