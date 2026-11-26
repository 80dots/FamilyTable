import { PageHeader } from "@/components/PageHeader";
import { IconTile } from "@/components/reui/icon-tile";
import { Panel } from "@/components/Panel";
import { Link } from "react-router-dom";
import {
  BookOpenText,
  Building2,
  CalendarDays,
  ChevronRight,
  ClipboardCheck,
  Mic,
  type LucideIcon,
} from "lucide-react";

/** 학습의 하위 메뉴. 기능을 더할 때 여기에 한 줄을 더한다 */
export const STUDY_MENU: { to: string; label: string; desc: string; icon: LucideIcon }[] = [
  {
    to: "/study/grade",
    label: "문제집 채점",
    desc: "다 푼 문제집을 찍으면 채점하고 풀이를 들려줍니다",
    icon: ClipboardCheck,
  },
  {
    to: "/study/books",
    label: "책 번역",
    desc: "책을 찍으면 한국어로 옮겨 읽어 주고, 낱말을 설명합니다",
    icon: BookOpenText,
  },
  {
    to: "/study/reading",
    label: "책읽기",
    desc: "책을 찍어 두고 소리 내어 읽으면, 제대로 읽었는지 들어 줍니다",
    icon: Mic,
  },
  {
    to: "/study/timetable",
    label: "시간표",
    desc: "학교·학원 시간표를 만들고, 겹치는 시간과 비는 시간을 살핍니다",
    icon: CalendarDays,
  },
  {
    to: "/study/academies",
    label: "학원 정보",
    desc: "학원과 교습소를 찾아 보고, 시간표에 넣습니다",
    icon: Building2,
  },
];

/** 학습: 하위 메뉴를 고른다 */
export function StudyHomePage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="학습" />
      <Panel as="ul" flush className="flex flex-col divide-y">
        {STUDY_MENU.map((m) => (
          <li key={m.to}>
            <Link
              to={m.to}
              className="hover:bg-muted/50 transition-colors flex items-center gap-3 p-4"
            >
              <IconTile aria-hidden="true">
                <m.icon />
              </IconTile>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{m.label}</span>
                <span className="text-muted-foreground text-sm">{m.desc}</span>
              </span>
              <ChevronRight className="text-muted-foreground size-4 shrink-0" />
            </Link>
          </li>
        ))}
      </Panel>
    </div>
  );
}
