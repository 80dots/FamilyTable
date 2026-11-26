import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  ChartColumn,
  ChevronRight,
  HandCoins,
  Home,
  LogOut,
  MessageCircle,
  MoreHorizontal,
  PiggyBank,
  Settings,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth, useIsAdmin, useLogout } from "@/app/auth";
import { Logo } from "@/components/Logo";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar";
import { STUDY_MENU } from "@/features/study/StudyHomePage";

/**
 * 넓은 화면(타블렛, PC)의 왼쪽 메뉴. shadcn 의 Sidebar 다.
 * 구성은 ReUI 의 sidebar 예제 셋을 따른다:
 *  - "Documentation nav with sub-menus" (c-sidebar-3): 머리의 이름과 찾기 칸, 이름을 눌러 접는 묶음, 지금 화면 아래에 펼쳐지는 하위 메뉴
 *  - "Application shell with a workspace switcher" (c-sidebar-1): 맨 아래의 계정 메뉴
 *  - "Icon rail that collapses" (c-sidebar-2): 접으면 아이콘만 남는다 (2026-11-25, 사용자가 정함: 완전히 감추지 않는다).
 *    머리의 로고와 맨 아래의 계정은 접어도 보이고(size="lg" 의 줄), 메뉴의 이름은 아이콘에 마우스를 올리면 뜨는 말풍선(tooltip)이 대신한다.
 *    패널의 가장자리(SidebarRail)를 눌러도 접고 편다
 * 기능을 붙일 때 여기와 app/menu.ts(휴대폰의 아래 탭과 더보기)에 한 줄씩 더한다 (메모, 일정 …).
 * 내용 위의 단추(SidebarTrigger)나 Ctrl+B 로 접고 편다 (collapsible="icon").
 * 접은 것은 Sidebar 가 쿠키(sidebar_state)에 적어 두어, 다시 들어와도 그대로다
 */
interface NavChild {
  to: string;
  label: string;
}

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** 주소가 꼭 같을 때만 고른 것으로 본다 (홈) */
  end?: boolean;
  /** 하위 메뉴: 그 화면 안에 있을 때 펼쳐 보인다 */
  children?: NavChild[];
  /** 관리자에게만 보인다 */
  adminOnly?: boolean;
}

interface NavSection {
  id: string;
  label: string;
  items: NavItem[];
}

/** 묶음들. 설정은 여기에 없다: 맨 아래의 계정 메뉴로 들어간다 */
const SECTIONS: NavSection[] = [
  {
    id: "menu",
    label: "메뉴",
    items: [
      { to: "/", label: "홈", icon: Home, end: true },
      { to: "/chat", label: "채팅", icon: MessageCircle },
    ],
  },
  {
    // 재무 (2026-11-26, 사용자가 정함: 사이드바의 가계부 메뉴를 재무로 바꾸고, 그 아래에 내 가계부 · 통합 가계부 · 대출 · 자산 · 통계를 둔다.
    // 가계부 화면 위의 보기 탭은 없앤다). 다섯은 한 화면(/ledger)의 보기(?view=)다: 주소가 꼭 같을 때만 고른 것으로 본다.
    // '통계'는 같은 날 '가계부 통계'로 이름을 바꾸고 통합 가계부 아래로 옮겼다 (사용자가 정함).
    // 자산은 같은 날 관리자에게만 보인다 (사용자가 정함)
    id: "finance",
    label: "재무",
    items: [
      { to: "/ledger", label: "내 가계부", icon: Wallet, end: true },
      { to: "/ledger?view=family", label: "통합 가계부", icon: Users, end: true },
      { to: "/ledger?view=stats", label: "가계부 통계", icon: ChartColumn, end: true },
      { to: "/ledger?view=loans", label: "대출", icon: HandCoins, end: true },
      { to: "/ledger?view=assets", label: "자산", icon: PiggyBank, end: true, adminOnly: true },
    ],
  },
  {
    id: "study",
    label: "학습",
    items: STUDY_MENU.map((m) => ({ to: m.to, label: m.label, icon: m.icon })),
  },
];

/** 이 주소가 그 메뉴의 안인가 */
const within = (path: string, to: string, end?: boolean) =>
  path === to || (!end && path.startsWith(to + "/"));

const matches = (label: string, query: string) => label.toLowerCase().includes(query);

/**
 * 찾는 말에 맞는 메뉴만 남긴다 (예제의 filterItems).
 * 이름이 맞는 메뉴는 하위 메뉴를 모두 지니고, 맞지 않는 메뉴는 맞는 하위 메뉴가 있을 때만 그것들과 함께 남는다
 */
function filterItems(items: NavItem[], query: string): NavItem[] {
  if (!query) return items;
  return items
    .map((item) =>
      matches(item.label, query)
        ? item
        : { ...item, children: item.children?.filter((child) => matches(child.label, query)) },
    )
    .filter((item) => matches(item.label, query) || (item.children?.length ?? 0) > 0);
}

/** 펼침을 알리는 화살표: 펼치면 아래를 본다 */
function Chevron({ open }: { open: boolean }) {
  return (
    <ChevronRight
      className={cn(
        "ml-auto size-4 shrink-0 opacity-60 transition-transform duration-200",
        open && "rotate-90",
      )}
      aria-hidden="true"
    />
  );
}

/**
 * 메뉴 한 줄과, 그 아래의 하위 메뉴.
 * 하위 메뉴는 그 화면 안에 있을 때(또는 찾는 중에) 펼쳐지고, 고른 표시는 가장 안쪽 것 하나에만 한다
 */
function NavRow({
  item,
  path,
  filtering,
  badge,
}: {
  item: NavItem;
  path: string;
  filtering: boolean;
  badge?: number;
}) {
  const active = within(path, item.to, item.end);
  const children = item.children !== undefined && (active || filtering) ? item.children : [];
  const inChild = children.some((child) => within(path, child.to));
  const current = active && !inChild;
  return (
    <SidebarMenuItem>
      {/* tooltip: 접어서 아이콘만 남았을 때 이름을 알려 준다 (펼쳐 있을 때는 뜨지 않는다) */}
      <SidebarMenuButton asChild isActive={current} tooltip={item.label}>
        <Link to={item.to} aria-current={current ? "page" : undefined}>
          <item.icon aria-hidden="true" />
          <span>{item.label}</span>
        </Link>
      </SidebarMenuButton>
      {/* 수는 링크의 옆에 둔다: 안에 넣으면 링크의 이름에 섞인다 */}
      {badge !== undefined && badge > 0 && (
        <SidebarMenuBadge aria-label={`읽지 않은 메시지 ${badge}개`}>
          {badge > 99 ? "99+" : badge}
        </SidebarMenuBadge>
      )}
      {/* 접었을 때는 수를 적을 자리가 없다 (SidebarMenuBadge 는 그때 감춰진다): 아이콘의 귀퉁이에 점으로 알린다 */}
      {badge !== undefined && badge > 0 && (
        <span
          aria-hidden="true"
          className="bg-primary ring-sidebar pointer-events-none absolute top-1 right-1 hidden size-2 rounded-full ring-2 group-data-[collapsible=icon]:block"
        />
      )}
      {children.length > 0 && (
        <SidebarMenuSub>
          {children.map((child) => {
            const here = within(path, child.to);
            return (
              <SidebarMenuSubItem key={child.to}>
                <SidebarMenuSubButton asChild isActive={here}>
                  <Link to={child.to} aria-current={here ? "page" : undefined}>
                    <span>{child.label}</span>
                  </Link>
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            );
          })}
        </SidebarMenuSub>
      )}
    </SidebarMenuItem>
  );
}

/**
 * 묶음 하나: 이름을 눌러 접고 편다 (예제의 DocsSection: Collapsible 이 SidebarGroup 을 감싸고, 이름이 곧 단추다).
 * 찾는 중에는 늘 펼쳐 둔다: 맞는 메뉴가 접힌 묶음 안에 숨지 않게
 */
function NavGroup({
  section,
  items,
  path,
  filtering,
  unread,
}: {
  section: NavSection;
  items: NavItem[];
  path: string;
  filtering: boolean;
  unread: number;
}) {
  const [open, setOpen] = useState(true);
  // 아이콘만 남게 접었을 때는 묶음을 늘 펼쳐 둔다: 접어 둔 묶음의 아이콘이 사라지지 않게 (묶음의 이름은 그때 보이지 않는다)
  const rail = useSidebar().state === "collapsed";
  const expanded = filtering || open || rail;
  return (
    <Collapsible open={expanded} onOpenChange={setOpen}>
      <SidebarGroup>
        <SidebarGroupLabel
          asChild
          className="hover:bg-sidebar-accent hover:text-sidebar-accent-foreground w-full"
        >
          {/* 접었을 때 이름은 보이지 않는다: 자판으로도 닿지 않게 한다 */}
          <CollapsibleTrigger tabIndex={rail ? -1 : undefined} aria-hidden={rail || undefined}>
            <span className="min-w-0 flex-1 truncate text-start">{section.label}</span>
            <Chevron open={expanded} />
          </CollapsibleTrigger>
        </SidebarGroupLabel>
        <CollapsibleContent>
          <SidebarGroupContent>
            <SidebarMenu>
              {items.map((item) => (
                <NavRow
                  key={item.to}
                  item={item}
                  path={path}
                  filtering={filtering}
                  badge={item.to === "/chat" ? unread : undefined}
                />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  );
}

/**
 * 맨 아래의 계정 메뉴 (c-sidebar-1 의 AccountMenu): 이름과 역할, 누르면 설정과 로그아웃.
 * 설정으로 들어가는 길은 여기뿐이다 (주 메뉴에 설정 줄이 없다). 그래서 설정 안에 있을 때는 이 단추가 고른 것으로 보인다.
 * 단추에 aria-label 을 달지 않는다: 보이는 이름이 곧 단추의 이름이다.
 * 메뉴는 오른쪽으로 연다: 메뉴가 화면의 왼쪽 아래 구석에 있어 아래로는 열 자리가 없다
 */
function AccountMenu({ inSettings }: { inSettings: boolean }) {
  const { user } = useAuth();
  const { logout, pending } = useLogout();
  if (!user) return null;
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              isActive={inSettings}
              className="aria-expanded:bg-sidebar-accent aria-expanded:text-sidebar-accent-foreground"
            >
              <Avatar>
                <AvatarFallback className="font-medium">
                  {Array.from(user.name.trim())[0] ?? "?"}
                </AvatarFallback>
              </Avatar>
              {/* 접으면 이름은 화면에서만 감춘다 (단추의 이름으로는 남는다). 아바타가 줄을 꽉 채운다 */}
              <span className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]:sr-only">
                <span className="truncate text-sm font-medium">{user.name}</span>
                <span className="text-sidebar-foreground/70 truncate text-xs">
                  {user.role === "admin" ? "관리자" : "구성원"}
                </span>
              </span>
              <MoreHorizontal
                className="ml-auto opacity-60 group-data-[collapsible=icon]:hidden"
                aria-hidden="true"
              />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="end" className="min-w-40">
            <DropdownMenuGroup>
              <DropdownMenuLabel>{user.name}</DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem asChild>
                <Link to="/settings" aria-current={inSettings ? "page" : undefined}>
                  <Settings aria-hidden="true" />
                  설정
                </Link>
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem disabled={pending} onSelect={() => void logout()}>
                <LogOut aria-hidden="true" />
                로그아웃
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

/** 왼쪽 메뉴. unread 는 읽지 않은 메시지의 수 (채팅 줄에 보인다) */
export function AppSidebar({ unread }: { unread: number }) {
  const location = useLocation();
  // 재무의 하위 메뉴는 가계부 화면의 보기(?view=)로 나뉜다: 그 보기까지를 주소로 본다 (달 ?m= 따위는 보지 않는다)
  const view = location.pathname === "/ledger" ? new URLSearchParams(location.search).get("view") : null;
  const path = view && view !== "mine" ? `/ledger?view=${view}` : location.pathname;
  // 찾는 말이 메뉴를 거른다. 무엇이 남고 무엇이 펼쳐지는지는 그리면서 셈한다
  const [query, setQuery] = useState("");
  // 접었을 때는 찾기 칸이 없다: 적어 둔 말로 거르지 않는다 (아이콘이 사라지지 않게)
  const rail = useSidebar().state === "collapsed";
  const needle = rail ? "" : query.trim().toLowerCase();
  const admin = useIsAdmin();
  const visible = SECTIONS.map((section) => ({
    section,
    items: filterItems(
      section.items.filter((item) => admin || !item.adminOnly),
      needle,
    ),
  })).filter((entry) => entry.items.length > 0);

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        {/*
          예제(c-sidebar-2)의 BrandButton: size="lg" 의 줄이라 접어도 32px 의 로고가 줄을 꽉 채워 남고,
          이름은 화면에서만 감춘다 (링크의 이름으로는 남는다).
          색은 앱의 primary 다: sidebar-primary 는 어두운 화면에서 파랑이라 앱의 색과 어긋난다
        */}
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild size="lg" tooltip="홈">
              <Link to="/">
                <span className="bg-primary flex size-8 shrink-0 items-center justify-center rounded-lg">
                  <Logo className="bg-primary-foreground size-5" />
                </span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium group-data-[collapsible=icon]:sr-only">
                  FamilyTable
                </span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        {/* 찾기 칸은 펼쳐 있을 때만 있다 */}
        <div className="group-data-[collapsible=icon]:hidden">
          <label htmlFor="menu-search" className="sr-only">
            메뉴 찾기
          </label>
          <SidebarInput
            id="menu-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="메뉴 찾기"
          />
        </div>
      </SidebarHeader>

      <SidebarContent role="navigation" aria-label="주 메뉴">
        {visible.map((entry) => (
          <NavGroup
            key={entry.section.id}
            section={entry.section}
            items={entry.items}
            path={path}
            filtering={needle !== ""}
            unread={unread}
          />
        ))}
        {visible.length === 0 && (
          <p className="text-sidebar-foreground/70 px-4 py-6 text-center text-xs">
            <span className="text-sidebar-foreground">{query.trim()}</span> 에 맞는 메뉴가 없습니다.
          </p>
        )}
      </SidebarContent>

      <SidebarFooter>
        {/* mx-0: SidebarSeparator 의 mx-2 가 줄을 오른쪽으로 밀어내는 것을 바로잡는다 (예제의 설명) */}
        <SidebarSeparator className="mx-0" />
        <AccountMenu inSettings={within(path, "/settings")} />
      </SidebarFooter>
      {/* 패널의 가장자리: 눌러서 접고 편다 (마우스를 위한 것. 자판으로는 위 줄의 단추나 Ctrl+B) */}
      <SidebarRail aria-label="메뉴 접기 또는 펴기" title="메뉴 접기 · 펴기" />
    </Sidebar>
  );
}
