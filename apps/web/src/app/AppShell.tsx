import { Fragment, useEffect, type CSSProperties, Suspense } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Ellipsis } from "lucide-react";
import { toast } from "sonner";
import { monthLabel } from "@/lib/format";
import { onServerEvent, startRealtime, stopRealtime, useRealtimeState } from "@/lib/realtime";
import { useTabs } from "@/lib/tabs";
import { cn } from "@/lib/utils";
import { Logo } from "@/components/Logo";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuth } from "@/app/auth";
import { AppSidebar } from "@/app/AppSidebar";
import { activeTab, MORE_PATH, trail } from "@/app/menu";
import { applyChatEvent, chatKeys, useUnread } from "@/features/chat/store";
import { bookKeys } from "@/features/book/keys";
import { ListSkeleton } from "@/components/States";

/** 메뉴의 폭 (앞서의 w-56 과 같다) */
const SIDEBAR_STYLE = { "--sidebar-width": "14rem" } as CSSProperties;

/** 지난번에 메뉴를 접어 두었는가 (Sidebar 가 적어 둔 쿠키) */
const menuHidden = () => document.cookie.split("; ").includes("sidebar_state=false");

/** 읽지 않은 메시지의 수 */
function UnreadCount({ count, className }: { count: number; className?: string }) {
  return (
    <span
      aria-label={`읽지 않은 메시지 ${count}개`}
      className={cn(
        "bg-primary text-primary-foreground flex h-4.5 min-w-4.5 items-center justify-center rounded-full px-1 text-xs leading-none font-semibold",
        className,
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** 로그인한 뒤의 화면 틀: 휴대폰은 아래 탭, 넓은 화면은 왼쪽 메뉴 */
export function AppShell() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const myId = useAuth().user?.id;
  const realtime = useRealtimeState();
  const path = useLocation().pathname;
  // 가계부는 표를 여러 개 나란히 놓으므로 화면을 넓게 쓴다
  // 책 번역의 읽기 화면도 사진과 번역을 나란히 놓으므로 넓게 쓴다
  const wide = path === "/ledger" || path.startsWith("/study/books/");
  // 채팅은 넓은 화면에서 화면 높이를 꽉 채운다 (목록과 방이 저마다 안에서 밀린다)
  const chat = path === "/chat" || path.startsWith("/chat/");
  const unread = useUnread().total;
  // 휴대폰의 아래 탭: 구성원이 고른 메뉴들(더보기 → 탭 메뉴 편집)과, 맨 오른쪽의 더보기
  const { tabs } = useTabs();
  const current = activeTab(path, tabs);
  // 넓은 화면의 위 줄에 보이는 현재 위치 (예: 학습 › 책 번역)
  const crumbs = trail(path);
  /** 채팅을 탭에 넣지 않았으면 읽지 않은 수를 더보기에 보인다 */
  const chatInTabs = tabs.some((t) => t.id === "chat");

  // 읽지 않은 메시지의 수를 탭의 제목과 (설치한 앱이면) 앱 아이콘에도 보인다
  useEffect(() => {
    document.title = unread > 0 ? `(${unread > 99 ? "99+" : unread}) FamilyTable` : "FamilyTable";
    const nav = navigator as Navigator & {
      setAppBadge?: (count: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    void (unread > 0 ? nav.setAppBadge?.(unread) : nav.clearAppBadge?.())?.catch(() => {});
  }, [unread]);

  useEffect(() => {
    startRealtime();
    const off = onServerEvent((e) => {
      if (e.type === "members.changed") {
        void qc.invalidateQueries({ queryKey: ["members"] });
        // 구성원이 들어오면 그 사람과의 대화방이 생긴다
        void qc.invalidateQueries({ queryKey: chatKeys.rooms });
      }
      // 연결이 (다시) 붙었다: 끊긴 동안 놓친 메시지가 있을 수 있으니 채팅을 서버의 것으로 맞춘다
      if (e.type === "hello") void qc.invalidateQueries({ queryKey: ["chat"] });
      applyChatEvent(qc, e);
      // 다른 기기나 가족이 가계부를 고쳤다 → 보고 있는 화면을 다시 받는다
      if (e.type === "ledger.changed") void qc.invalidateQueries({ queryKey: ["ledger"] });
      // 가족이 그 달의 정산 완료 알림을 보냈다 → 열어 둔 화면에 알린다 (보낸 사람에게는 띄우지 않는다).
      // ReUI 의 sonner 예제 "Action Button"(c-sonner-6)의 구성: 한 줄의 알림과 그 안의 단추
      if (e.type === "ledger.settled" && e.userId !== myId) {
        const ym = e.yearMonth;
        toast(`${e.name}님이 가계부 정산을 마쳤습니다`, {
          description: monthLabel(ym),
          // 여느 알림(4초)보다 오래 둔다: 다른 일을 하던 중에 뜬다
          duration: 10_000,
          action: { label: "보기", onClick: () => navigate(`/ledger?view=family&m=${ym}`) },
        });
      }
      // 채점이 끝났거나 질문의 답이 왔다
      if (e.type === "study.changed") void qc.invalidateQueries({ queryKey: ["study"] });
      // 책의 한 면이 번역됐다
      if (e.type === "book.changed") void qc.invalidateQueries({ queryKey: bookKeys.all });
      // 책읽기의 준비가 나아갔다
      if (e.type === "reading.changed") void qc.invalidateQueries({ queryKey: ["reading"] });
      // 가족 누군가가 시간표나 레퍼런스를 고쳤다, 안내문을 다 읽었다
      if (e.type === "timetable.changed") void qc.invalidateQueries({ queryKey: ["timetable"] });
    });
    return () => {
      off();
      stopRealtime();
    };
  }, [qc, navigate, myId]);

  return (
    // TooltipProvider: 접은 메뉴의 아이콘에 이름을 띄우는 말풍선(SidebarMenuButton 의 tooltip)에 필요하다
    <TooltipProvider>
    <SidebarProvider
      defaultOpen={!menuHidden()}
      style={SIDEBAR_STYLE}
      className="min-h-dvh flex-col md:flex-row"
    >
      <AppSidebar unread={unread} />

      <div className={cn("flex min-w-0 flex-1 flex-col", chat && "md:h-dvh")}>
        <header className="bg-background sticky top-0 z-10 flex h-14 items-center gap-2 border-b px-4 md:hidden">
          <Link to="/" aria-label="FamilyTable 홈" className="flex items-center gap-2">
            <Logo className="size-7" />
            <span className="font-semibold">FamilyTable</span>
          </Link>
        </header>
        {/*
          넓은 화면: 메뉴를 아이콘만 남게 접고 다시 펴는 단추와 현재 위치가 있는 줄 (내용을 밀어도 위에 붙어 있다).
          ReUI 의 sidebar 예제 c-sidebar-1 의 머리 줄의 구성이다 (SidebarTrigger + shadcn 의 Breadcrumb)
        */}
        <div className="bg-background sticky top-0 z-10 hidden h-12 shrink-0 items-center gap-2 border-b px-4 md:flex">
          <SidebarTrigger
            className="-ml-1"
            aria-label="메뉴 접기 또는 펴기"
            title="메뉴 접기 · 펴기 (Ctrl+B)"
          />
          <Breadcrumb className="min-w-0" aria-label="현재 위치">
            <BreadcrumbList className="flex-nowrap">
              {crumbs.map((crumb, i) => (
                <Fragment key={crumb.to}>
                  {i > 0 && <BreadcrumbSeparator />}
                  <BreadcrumbItem className="min-w-0">
                    {crumb.current ? (
                      <BreadcrumbPage className="truncate">{crumb.label}</BreadcrumbPage>
                    ) : (
                      <BreadcrumbLink asChild className="truncate">
                        <Link to={crumb.to}>{crumb.label}</Link>
                      </BreadcrumbLink>
                    )}
                  </BreadcrumbItem>
                </Fragment>
              ))}
            </BreadcrumbList>
          </Breadcrumb>
        </div>
        {realtime === "closed" && (
          <p
            role="status"
            className="bg-muted text-muted-foreground px-4 py-1.5 text-center text-xs"
          >
            서버와 연결이 끊겼습니다. 다시 연결하는 중입니다.
          </p>
        )}
        <main
          className={cn(
            "mx-auto w-full flex-1 p-4 pb-24 md:p-8",
            chat
              ? "max-w-3xl md:min-h-0 md:max-w-none md:p-0"
              : wide
                ? "max-w-[100rem]"
                : "max-w-3xl",
          )}
        >
          <Suspense fallback={<ListSkeleton />}>
            <Outlet />
          </Suspense>
        </main>
      </div>

      <nav
        aria-label="주 메뉴"
        className="bg-background fixed inset-x-0 bottom-0 z-10 flex border-t pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {tabs.map((tab) => (
          <Link
            key={tab.id}
            to={tab.to}
            aria-current={current === tab ? "page" : undefined}
            className={cn(
              "flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-0.5 text-xs font-medium",
              current === tab ? "text-primary-ink" : "text-muted-foreground",
            )}
          >
            <span className="relative">
              <tab.icon className="size-5" />
              {tab.id === "chat" && unread > 0 && (
                <UnreadCount count={unread} className="absolute -top-1.5 left-3" />
              )}
            </span>
            <span className="max-w-full truncate">{tab.tab ?? tab.label}</span>
          </Link>
        ))}
        {/* 더보기: 탭에 넣지 않은 메뉴와 설정. 탭의 어느 메뉴에도 들지 않는 화면에 있으면 이것이 고른 것으로 보인다 */}
        <Link
          to={MORE_PATH}
          aria-current={current === null ? "page" : undefined}
          className={cn(
            "flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-0.5 text-xs font-medium",
            current === null ? "text-primary-ink" : "text-muted-foreground",
          )}
        >
          <span className="relative">
            <Ellipsis className="size-5" />
            {!chatInTabs && unread > 0 && (
              <UnreadCount count={unread} className="absolute -top-1.5 left-3" />
            )}
          </span>
          더보기
        </Link>
      </nav>
      {/* 화면 위쪽에 뜨는 알림 (shadcn 의 sonner). 위에 두어 휴대폰의 아래 탭과 입력 칸을 가리지 않는다 */}
      <Toaster position="top-center" />
    </SidebarProvider>
    </TooltipProvider>
  );
}
