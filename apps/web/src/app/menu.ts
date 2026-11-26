import {
  BookOpenText,
  Building2,
  CalendarDays,
  ClipboardCheck,
  GraduationCap,
  Home,
  MessageCircle,
  Mic,
  Settings,
  Wallet,
  type LucideIcon,
} from "lucide-react";

/**
 * 앱의 메뉴. 휴대폰의 아래 탭, "더보기" 화면, 홈 화면이 함께 쓴다.
 * 기능을 붙일 때 여기에 한 줄을 더하면 "더보기"에 나오고, 탭에 넣을 수 있게 된다 (홈의 요약 카드는 pages/HomePage.tsx 에 더한다).
 */
export interface MenuItem {
  /** 탭 설정에 적어 두는 이름 (바꾸면 저장해 둔 탭에서 빠진다) */
  id: string;
  to: string;
  label: string;
  /** 탭에 쓰는 짧은 이름 (없으면 label) */
  tab?: string;
  desc: string;
  icon: LucideIcon;
  /** 주소가 꼭 같을 때만 고른 것으로 본다 (홈) */
  end?: boolean;
}

/** 탭에 넣을 수 있는 메뉴들 */
export const MENUS: MenuItem[] = [
  { id: "home", to: "/", label: "홈", desc: "모든 메뉴를 한눈에", icon: Home, end: true },
  { id: "chat", to: "/chat", label: "채팅", desc: "가족끼리 나누는 대화", icon: MessageCircle },
  // 재무 (2026-11-26, 사용자가 정함: 가계부 메뉴의 이름을 재무로. 그 안에 내 가계부 · 통합 가계부 · 대출 · 자산 · 통계)
  {
    id: "ledger",
    to: "/ledger",
    label: "재무",
    // 자산은 관리자에게만 보여(같은 날 사용자가 정함) 설명에서 뺐다 (구성원에게 없는 메뉴를 적지 않게)
    desc: "가계부, 통합 가계부, 가계부 통계, 대출",
    icon: Wallet,
  },
  {
    id: "study",
    to: "/study",
    label: "학습",
    desc: "문제집 채점, 책 번역, 책읽기, 시간표, 학원 정보",
    icon: GraduationCap,
  },
  {
    id: "grade",
    to: "/study/grade",
    label: "문제집 채점",
    tab: "채점",
    desc: "다 푼 문제집을 찍으면 채점하고 풀이를 들려줍니다",
    icon: ClipboardCheck,
  },
  {
    id: "books",
    to: "/study/books",
    label: "책 번역",
    desc: "책을 찍으면 한국어로 옮겨 읽어 주고, 낱말을 설명합니다",
    icon: BookOpenText,
  },
  {
    id: "reading",
    to: "/study/reading",
    label: "책읽기",
    desc: "책을 찍어 두고 소리 내어 읽으면, 제대로 읽었는지 들어 줍니다",
    icon: Mic,
  },
  {
    id: "timetable",
    to: "/study/timetable",
    label: "시간표",
    desc: "학교·학원 시간표를 만들고, 겹치는 시간과 비는 시간을 살핍니다",
    icon: CalendarDays,
  },
  {
    id: "academies",
    to: "/study/academies",
    label: "학원 정보",
    tab: "학원",
    desc: "학원과 교습소를 찾아 보고, 시간표에 넣습니다",
    icon: Building2,
  },
];

/** 설정은 탭에 넣지 않는다: 늘 "더보기"에 있다 */
export const SETTINGS_MENU: MenuItem = {
  id: "settings",
  to: "/settings",
  label: "설정",
  desc: "화면, 계정, 관리",
  icon: Settings,
};

export const MORE_PATH = "/more";

/** 관리자만 들어가는 설정 화면들 (왼쪽 메뉴에서 설정 아래에 펼쳐지고, 현재 위치에 이름이 나온다) */
export const ADMIN_SETTINGS: { to: string; label: string }[] = [
  { to: "/settings/members", label: "구성원과 초대" },
  { to: "/settings/ai", label: "AI" },
  { to: "/settings/fish-audio", label: "Fish Audio (음성)" },
  { to: "/settings/neis", label: "학교 시간표 (NEIS)" },
  { to: "/settings/system", label: "시스템 상태" },
];

/** 이름을 아는 화면들: 내용 위의 현재 위치(Breadcrumb)가 쓴다 */
const PAGES: { to: string; label: string; end?: boolean }[] = [
  ...MENUS,
  SETTINGS_MENU,
  { to: "/ledger/settings", label: "가계부 설정" },
  ...ADMIN_SETTINGS,
  { to: MORE_PATH, label: "더보기" },
];

/**
 * 지금 주소까지의 길: 바깥 화면부터 안쪽 화면까지 (예: 학습 › 책 번역).
 * current 는 그 화면이 바로 지금 화면인가 (책 한 권을 읽는 화면처럼 더 안쪽이면 false: 이름을 모르니 길에는 넣지 않는다)
 */
export function trail(path: string): { to: string; label: string; current: boolean }[] {
  return PAGES.filter((p) => path === p.to || (!p.end && path.startsWith(p.to + "/")))
    .sort((a, b) => a.to.length - b.to.length)
    .map((p) => ({ to: p.to, label: p.label, current: path === p.to }));
}

export function menuOf(id: string): MenuItem | undefined {
  return MENUS.find((m) => m.id === id);
}

/** 이 주소가 그 메뉴의 안인가 */
export function inMenu(path: string, menu: MenuItem): boolean {
  return path === menu.to || (!menu.end && path.startsWith(menu.to + "/"));
}

/**
 * 지금 주소에서 고른 것으로 보일 탭. 학습과 문제집 채점을 함께 넣었을 때처럼 여럿이 맞으면 주소가 더 긴(더 안쪽의) 것을 고른다.
 * 맞는 탭이 없으면 null (그때는 "더보기"가 고른 것으로 보인다)
 */
export function activeTab(path: string, tabs: MenuItem[]): MenuItem | null {
  let best: MenuItem | null = null;
  for (const tab of tabs)
    if (inMenu(path, tab) && (!best || tab.to.length > best.to.length)) best = tab;
  return best;
}
