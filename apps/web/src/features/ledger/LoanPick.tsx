import {
  loanInstallmentFor,
  loanStatus,
  type LedgerLoan,
  type LoanInstallment,
} from "@famtable/shared";
import { currentYearMonth, monthLabel, won } from "@/lib/format";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";

/** 내 대출 목록의 조회 열쇠 (대출 보기와 표가 같은 것을 쓴다) */
export const LOANS_KEY = ["ledger", "loans"] as const;

/**
 * 표의 줄에서 분류를 '원리금'으로 고르면 뜨는 창 (2026-11-26, 사용자가 정함: 항목이 원리금이면 등록된 대출 카드를 골라
 * 원리금이 자동으로 입력되게 한다). 대출을 고르면 그 달에 낼 회차의 원리금이 금액 칸에,
 * "대출명 N회차"가 사용내역 칸에 들어간다 (2026-11-26, 사용자가 정함). 대출의 납입 내역과는 잇지 않는다 (같은 날 사용자가 정함:
 * 한때 그 줄이 납입 내역이 되게 했다가 없앴다. 납입 내역은 대출 카드에서 따로 적는다)
 * 창은 shadcn 의 Dialog, 목록은 Item 을 단추로 쓴 것이다 (눌렀다 뗄 때 고른다). 고르지 않고 닫아도 분류는 그대로 원리금이다
 */
export function LoanPickDialog({
  loans,
  yearMonth,
  onPick,
  onClose,
}: {
  loans: LedgerLoan[];
  /** 줄을 적는 표의 달 */
  yearMonth: string;
  onPick: (loan: LedgerLoan, installment: LoanInstallment) => void;
  onClose: () => void;
}) {
  const thisMonth = currentYearMonth();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>대출 고르기</DialogTitle>
          <DialogDescription className="break-keep">
            고른 대출의 {monthLabel(yearMonth)} 원리금을 금액에, 대출명과 회차를 사용내역에 넣습니다.
          </DialogDescription>
        </DialogHeader>
        <ItemGroup className="max-h-[50vh] gap-2 overflow-y-auto">
          {loans.map((loan) => {
            const installment = loanInstallmentFor(loan, yearMonth, thisMonth);
            const status = loanStatus(loan);
            return (
              <Item key={loan.id} variant="outline" size="sm" asChild>
                <button
                  type="button"
                  className="hover:bg-muted/60 w-full text-left disabled:pointer-events-none disabled:opacity-50"
                  disabled={!installment}
                  onClick={() => installment && onPick(loan, installment)}
                >
                  <ItemContent className="min-w-0">
                    <ItemTitle className="max-w-full">
                      <span className="truncate">{loan.name}</span>
                      {status.done && <Badge variant="success-light">상환 완료</Badge>}
                    </ItemTitle>
                    {installment && (
                      <ItemDescription className="tabular-nums">
                        {installment.n}회차 · 원금 {installment.principal.toLocaleString("ko-KR")} + 이자{" "}
                        {installment.interest.toLocaleString("ko-KR")}
                      </ItemDescription>
                    )}
                  </ItemContent>
                  {installment && (
                    <ItemActions>
                      <span className="text-base font-semibold tabular-nums">{won(installment.payment)}</span>
                    </ItemActions>
                  )}
                </button>
              </Item>
            );
          })}
        </ItemGroup>
        <Button variant="outline" onClick={onClose}>
          고르지 않기
        </Button>
      </DialogContent>
    </Dialog>
  );
}
