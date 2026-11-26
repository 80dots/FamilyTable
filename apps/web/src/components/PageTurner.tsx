import type { ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Pagination, PaginationContent, PaginationItem } from "@/components/ui/pagination";

/**
 * 면을 앞뒤로 넘기는 단추와 "지금 면 / 모든 면". 책 번역과 책읽기의 사진 보기가 쓴다.
 * ReUI 의 pagination 예제 "Centered Page Info"(c-pagination-8)의 구성이다: 양 끝의 화살표와 가운데의 면 수.
 * 예제와 다른 곳: 면은 주소가 아니라 화면의 상태로 넘기므로 링크(PaginationLink) 대신 단추를 쓴다
 * (끝 면에서 단추를 끌 수 있다)
 */
export function PageTurner({
  page,
  count,
  onTurn,
  note,
  className,
}: {
  /** 보고 있는 면 (1부터) */
  page: number;
  count: number;
  onTurn: (page: number) => void;
  /** 면 수 뒤에 덧붙일 말: "(읽는 곳은 3면)" */
  note?: ReactNode;
  className?: string;
}) {
  return (
    <Pagination aria-label="면 넘기기" className={cn(className)}>
      <PaginationContent className="w-full justify-between">
        <PaginationItem>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="앞 면"
            disabled={page <= 1}
            onClick={() => onTurn(page - 1)}
          >
            <ChevronLeftIcon className="size-4" />
          </Button>
        </PaginationItem>
        <PaginationItem>
          <span aria-live="polite" className="text-muted-foreground px-1 text-xs tabular-nums">
            <span className="text-foreground font-medium">{page}</span> /{" "}
            <span className="text-foreground font-medium">{count}</span>면{note}
          </span>
        </PaginationItem>
        <PaginationItem>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="다음 면"
            disabled={page >= count}
            onClick={() => onTurn(page + 1)}
          >
            <ChevronRightIcon className="size-4" />
          </Button>
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  );
}
