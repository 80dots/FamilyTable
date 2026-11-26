import { PageHeader } from "@/components/PageHeader";
import { IconTile } from "@/components/reui/icon-tile";
import { EmptyState } from "@/components/States";
import { Panel } from "@/components/Panel";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowDown, ArrowUp, ChevronRight, Minus, Plus, SlidersHorizontal } from "lucide-react";
import { SETTINGS_MENU, type MenuItem } from "@/app/menu";
import { DEFAULT_TABS, setTabs, TABS_MAX, useTabs } from "@/lib/tabs";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useUnread } from "@/features/chat/store";

/** 메뉴 한 줄 (누르면 그 메뉴로 간다) */
function MenuRow({ menu, count = 0 }: { menu: MenuItem; count?: number }) {
  return (
    <li>
      <Link
        to={menu.to}
        className="hover:bg-muted/50 transition-colors flex items-center gap-3 p-4"
      >
        <IconTile aria-hidden="true">
          <menu.icon />
        </IconTile>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium">{menu.label}</span>
          <span className="text-muted-foreground truncate text-sm">{menu.desc}</span>
        </span>
        {count > 0 && (
          <span
            aria-label={`읽지 않은 메시지 ${count}개`}
            className="bg-primary text-primary-foreground flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-semibold"
          >
            {count > 99 ? "99+" : count}
          </span>
        )}
        <ChevronRight className="text-muted-foreground size-4 shrink-0" />
      </Link>
    </li>
  );
}

/** 아래 탭에 넣을 메뉴를 고르고 순서를 바꾼다. 바꾸는 대로 바로 적용된다 */
function TabEditor() {
  const { tabs, rest, isDefault } = useTabs();
  const ids = tabs.map((t) => t.id);
  const full = tabs.length >= TABS_MAX;
  /** i 번째를 한 칸 앞(-1)이나 뒤(1)로 */
  function move(i: number, dir: -1 | 1) {
    const next = [...ids];
    const j = i + dir;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j]!, next[i]!];
    setTabs(next);
  }
  return (
    <>
      <section className="flex flex-col gap-1.5">
        <h3 className="text-muted-foreground text-xs font-medium">
          탭에 넣은 메뉴 {tabs.length} / {TABS_MAX} (왼쪽부터 이 순서로 놓입니다)
        </h3>
        {tabs.length === 0 ? (
          <EmptyState title={"탭에 넣은 메뉴가 없습니다."} description={"아래에서 넣어 주세요."} />
        ) : (
          <Panel as="ul" flush className="flex flex-col divide-y">
            {tabs.map((menu, i) => (
              <li key={menu.id} className="flex items-center gap-2 py-1.5 pr-1.5 pl-3">
                <menu.icon className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{menu.label}</span>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`${menu.label} 앞으로`}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUp />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`${menu.label} 뒤로`}
                  disabled={i === tabs.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`${menu.label} 탭에서 빼기`}
                  onClick={() => setTabs(ids.filter((id) => id !== menu.id))}
                >
                  <Minus />
                </Button>
              </li>
            ))}
          </Panel>
        )}
      </section>
      {rest.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-muted-foreground text-xs font-medium">
            넣을 수 있는 메뉴{full && ` (${TABS_MAX}개까지 넣습니다. 먼저 하나를 빼 주세요)`}
          </h3>
          <Panel as="ul" flush className="flex flex-col divide-y">
            {rest.map((menu) => (
              <li key={menu.id} className="flex items-center gap-2 py-1.5 pr-1.5 pl-3">
                <menu.icon className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{menu.label}</span>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`${menu.label} 탭에 넣기`}
                  disabled={full}
                  onClick={() => setTabs([...ids, menu.id])}
                >
                  <Plus />
                </Button>
              </li>
            ))}
          </Panel>
        </section>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-muted-foreground min-w-48 flex-1 text-xs">
          맨 오른쪽의 더보기는 늘 있습니다. 탭에 넣지 않은 메뉴와 설정은 더보기에 나옵니다. 이
          기기에 저장됩니다.
        </p>
        {!isDefault && (
          <Button variant="ghost" size="sm" onClick={() => setTabs(DEFAULT_TABS)}>
            기본으로
          </Button>
        )}
      </div>
    </>
  );
}

/** 더보기: 아래 탭에 넣지 않은 메뉴와 설정, 그리고 탭 메뉴 편집 */
export function MorePage() {
  const { tabs, rest } = useTabs();
  const unread = useUnread().total;
  const [editing, setEditing] = useState(false);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="더보기" />
      <Panel as="ul" flush className="flex flex-col divide-y">
        {rest.map((menu) => (
          <MenuRow key={menu.id} menu={menu} count={menu.id === "chat" ? unread : 0} />
        ))}
        <MenuRow menu={SETTINGS_MENU} />
      </Panel>

      <Panel as="section" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex min-w-40 flex-1 flex-col gap-0.5">
            <h2 className="font-medium">아래 탭 메뉴</h2>
            <p className="text-muted-foreground text-sm">
              {tabs.length > 0 ? tabs.map((t) => t.label).join(" · ") : "넣은 메뉴가 없습니다"}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            <SlidersHorizontal />탭 메뉴 편집
          </Button>
        </div>
      </Panel>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>탭 메뉴 편집</DialogTitle>
            <DialogDescription>
              화면 아래의 탭에 넣을 메뉴를 고르고 순서를 정합니다.
            </DialogDescription>
          </DialogHeader>
          <TabEditor />
        </DialogContent>
      </Dialog>
    </div>
  );
}
