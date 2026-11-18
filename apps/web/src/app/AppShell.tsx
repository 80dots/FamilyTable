import { useEffect } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Home, Settings, Wallet, type LucideIcon } from "lucide-react";
import { onServerEvent, startRealtime, stopRealtime, useRealtimeState } from "@/lib/realtime";
import { cn } from "@/lib/utils";
import { Logo } from "@/components/Logo";

/** 기능을 붙일 때 여기에 한 줄을 더한다 (채팅, 메모, 일정 …) */
const NAV: { to: string; label: string; icon: LucideIcon; end?: boolean }[] = [
  { to: "/", label: "홈", icon: Home, end: true },
  { to: "/ledger", label: "가계부", icon: Wallet },
  { to: "/settings", label: "설정", icon: Settings },
];

/** 로그인한 뒤의 화면 틀: 휴대폰은 아래 탭, 넓은 화면은 왼쪽 메뉴 */
export function AppShell() {
  const qc = useQueryClient();
  const realtime = useRealtimeState();
  // 가계부는 표를 여러 개 나란히 놓으므로 화면을 넓게 쓴다
  const wide = useLocation().pathname.startsWith("/ledger");

  useEffect(() => {
    startRealtime();
    const off = onServerEvent((e) => {
      if (e.type === "members.changed") void qc.invalidateQueries({ queryKey: ["members"] });
      // 다른 기기나 가족이 가계부를 고쳤다 → 보고 있는 화면을 다시 받는다
      if (e.type === "ledger.changed") void qc.invalidateQueries({ queryKey: ["ledger"] });
    });
    return () => {
      off();
      stopRealtime();
    };
  }, [qc]);

  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <aside className="bg-background sticky top-0 hidden h-dvh w-56 shrink-0 flex-col gap-1 border-r p-3 md:flex">
        <div className="mb-3 flex items-center gap-2 px-2 py-1">
          <Logo />
          <span className="text-lg font-semibold">FamTable</span>
        </div>
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) =>
              cn(
                "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium",
                isActive
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )
            }
          >
            <item.icon className="size-4" />
            {item.label}
          </NavLink>
        ))}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="bg-background sticky top-0 z-10 flex h-14 items-center gap-2 border-b px-4 md:hidden">
          <Logo className="size-7" />
          <span className="font-semibold">FamTable</span>
        </header>
        {realtime === "closed" && (
          <p role="status" className="bg-muted text-muted-foreground px-4 py-1.5 text-center text-xs">
            서버와 연결이 끊겼습니다. 다시 연결하는 중입니다.
          </p>
        )}
        <main className={cn("mx-auto w-full flex-1 p-4 pb-24 md:p-8", wide ? "max-w-[100rem]" : "max-w-3xl")}>
          <Outlet />
        </main>
      </div>

      <nav
        aria-label="주 메뉴"
        className="bg-background fixed inset-x-0 bottom-0 z-10 flex border-t pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) =>
              cn(
                "flex min-h-14 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium",
                isActive ? "text-primary" : "text-muted-foreground",
              )
            }
          >
            <item.icon className="size-5" />
            {item.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
