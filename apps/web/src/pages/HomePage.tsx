import { Link } from "react-router-dom";
import {
  CalendarDays,
  ChevronRight,
  Lightbulb,
  MessageCircle,
  StickyNote,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { useAuth } from "@/app/auth";
import { Badge } from "@/components/ui/badge";

/** 기능 목록. to 가 있으면 들어갈 수 있고, 없으면 아직 만들지 않은 것 */
const FEATURES: { label: string; desc: string; icon: LucideIcon; to?: string }[] = [
  { label: "가계부", desc: "월 단위로 적고 정산합니다", icon: Wallet, to: "/ledger" },
  { label: "채팅", desc: "가족끼리 나누는 대화", icon: MessageCircle },
  { label: "메모", desc: "장보기 목록, 기억해 둘 것", icon: StickyNote },
  { label: "일정", desc: "가족 일정을 한곳에서", icon: CalendarDays },
  { label: "스마트싱스", desc: "집 안 기기 켜고 끄기", icon: Lightbulb },
];

export function HomePage() {
  const { user } = useAuth();
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">{user?.name}님, 안녕하세요</h1>
      <ul className="flex flex-col divide-y rounded-xl border">
        {FEATURES.map((f) => {
          const body = (
            <>
              <span className="bg-secondary flex size-10 shrink-0 items-center justify-center rounded-lg">
                <f.icon className="size-5" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{f.label}</span>
                <span className="text-muted-foreground truncate text-sm">{f.desc}</span>
              </span>
              {f.to ? (
                <ChevronRight className="text-muted-foreground size-4" />
              ) : (
                <Badge variant="secondary">준비 중</Badge>
              )}
            </>
          );
          return (
            <li key={f.label}>
              {f.to ? (
                <Link to={f.to} className="hover:bg-accent/60 flex items-center gap-3 p-4">
                  {body}
                </Link>
              ) : (
                <div className="flex items-center gap-3 p-4 opacity-70">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
