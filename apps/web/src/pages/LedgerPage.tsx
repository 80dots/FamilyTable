import { Wallet } from "lucide-react";

/** 가계부 자리. 다음 단계(PLAN.md 의 Phase 1)에서 월별 화면으로 바뀐다 */
export function LedgerPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">가계부</h1>
      <div className="text-muted-foreground flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-16 text-center">
        <Wallet className="size-8" />
        <p className="text-foreground font-medium">가계부는 아직 준비 중입니다</p>
        <p className="max-w-sm text-sm">
          다음 단계에서 내 가계부를 월 단위로 적고 정산하는 화면과, 공개한 항목을 모아 보는 통합
          가계부가 들어옵니다.
        </p>
      </div>
    </div>
  );
}
