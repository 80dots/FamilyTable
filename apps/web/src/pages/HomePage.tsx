import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/reui/badge";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Loader2 } from "lucide-react";
import { clockText, summarizeLedger, TIMETABLE_DAY_NAMES, timetableIssues } from "@famtable/shared";
import { api } from "@/lib/api";
import { currentYearMonth, monthLabel, won } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAuth } from "@/app/auth";
import { menuOf, type MenuItem } from "@/app/menu";
import { bookKeys } from "@/features/book/keys";
import { Avatar, listTimeLabel, previewOf, roomName } from "@/features/chat/parts";
import { useChatRooms, useUnread } from "@/features/chat/store";
import { monthKey } from "@/features/ledger/store";
import { CountLine, studyTime } from "@/features/study/parts";
import { timetableKeys } from "@/features/timetable/parts";

/**
 * 홈: 메뉴마다 카드 하나에 요약을 보여 준다. 카드를 누르면 그 메뉴로 간다.
 * 카드는 그 메뉴의 화면이 쓰는 조회를 그대로 쓴다 (같은 캐시를 쓰고, 서버의 알림으로 함께 새로 받는다).
 * 메뉴를 붙이면 app/menu.ts 에 한 줄을 더하고, 여기에 요약 카드를 하나 더한다.
 */

/**
 * 요약 카드의 틀. ReUI 의 card 예제 "Label & Link"(c-card-18)의 구성이다:
 * 위의 띠에 그림과 메뉴의 이름(오른쪽에 덧붙일 것), 그 아래에 요약, 맨 아래에 그 메뉴로 가는 링크.
 * 링크가 카드 전체를 덮어(after:inset-0) 카드의 어디를 눌러도 그 메뉴로 간다.
 */
function SummaryCard({
  menu,
  aside,
  children,
}: {
  menu: MenuItem;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="min-w-0">
      <Card className="relative h-full p-0">
        <CardContent className="flex h-full flex-col p-0">
          <div className="border-b px-4 py-3">
            <div className="text-muted-foreground flex items-center gap-2 [&>svg]:size-4">
              <menu.icon aria-hidden="true" />
              <span className="text-foreground min-w-0 flex-1 truncate text-sm font-medium">
                {menu.label}
              </span>
              {aside}
            </div>
          </div>
          <div className="flex flex-1 flex-col gap-3 p-4">
            {children}
            <Link
              to={menu.to}
              className="text-primary mt-auto inline-flex items-center gap-1 self-start text-xs font-medium after:absolute after:inset-0 hover:underline"
            >
              {menu.label} 열기
              <ChevronRight aria-hidden="true" className="size-2.5 shrink-0" />
            </Link>
          </div>
        </CardContent>
      </Card>
    </li>
  );
}

/** 요약을 받는 중, 받지 못함, 보여 줄 것이 없음 */
function Note({ children }: { children: ReactNode }) {
  return <span className="text-muted-foreground text-sm">{children}</span>;
}

function Pending() {
  return <Loader2 aria-label="불러오는 중" className="text-muted-foreground size-4 animate-spin" />;
}

/** 채팅: 읽지 않은 수와, 방마다의 마지막 말 */
function ChatCard({ menu, myId }: { menu: MenuItem; myId: string }) {
  const rooms = useChatRooms();
  const unread = useUnread();
  // 마지막 말이 있는 방을 새 말이 온 순서로
  const list = (rooms.data ?? [])
    .filter((r) => r.lastMessage)
    .sort((a, b) => (a.lastMessage!.createdAt < b.lastMessage!.createdAt ? 1 : -1))
    .slice(0, 3);
  return (
    <SummaryCard
      menu={menu}
      aside={
        unread.total > 0 && (
          <span className="bg-primary text-primary-foreground flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-semibold">
            {unread.total > 99 ? "99+" : unread.total}
            <span className="sr-only">개의 읽지 않은 메시지</span>
          </span>
        )
      }
    >
      {rooms.isPending ? (
        <Pending />
      ) : rooms.isError ? (
        <Note>불러오지 못했습니다</Note>
      ) : list.length === 0 ? (
        <Note>아직 나눈 대화가 없습니다</Note>
      ) : (
        <span className="flex flex-col gap-2.5">
          {list.map((room) => {
            const last = room.lastMessage!;
            const who = last.deleted ? "" : last.senderId === myId ? "나: " : "";
            const count = unread.of(room);
            return (
              <span key={room.id} className="flex items-center gap-2.5">
                {room.kind === "family" ? (
                  <Avatar kind="family" className="size-8 text-sm" />
                ) : (
                  <Avatar
                    id={room.peer?.id ?? ""}
                    name={room.peer?.name ?? ""}
                    className="size-8 text-sm"
                  />
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                      {roomName(room)}
                    </span>
                    <time
                      dateTime={last.createdAt}
                      className="text-muted-foreground shrink-0 text-xs"
                    >
                      {listTimeLabel(last.createdAt)}
                    </time>
                  </span>
                  <span
                    className={cn(
                      "truncate text-sm",
                      count > 0 ? "text-foreground font-medium" : "text-muted-foreground",
                    )}
                  >
                    {who}
                    {previewOf(last)}
                  </span>
                </span>
              </span>
            );
          })}
        </span>
      )}
    </SummaryCard>
  );
}

/** 가계부: 이번 달 내 표들의 지출과 수입 */
function LedgerCard({ menu }: { menu: MenuItem }) {
  const yearMonth = currentYearMonth();
  const month = useQuery({
    queryKey: monthKey(yearMonth),
    queryFn: () => api.ledger.month(yearMonth),
  });
  const tables = month.data?.tables ?? [];
  const { totals } = summarizeLedger(tables);
  return (
    <SummaryCard
      menu={menu}
      aside={<span className="text-muted-foreground text-sm">{monthLabel(yearMonth)}</span>}
    >
      {month.isPending ? (
        <Pending />
      ) : month.isError ? (
        <Note>불러오지 못했습니다</Note>
      ) : tables.length === 0 ? (
        <Note>이번 달 표가 아직 없습니다</Note>
      ) : (
        <span className="flex flex-col gap-2">
          <span className="grid grid-cols-2 gap-3">
            <span className="flex flex-col">
              <span className="text-muted-foreground text-xs">지출</span>
              <span className="truncate text-lg font-semibold">{won(totals.expense)}</span>
            </span>
            <span className="flex flex-col">
              <span className="text-muted-foreground text-xs">수입</span>
              <span className="text-primary-ink truncate text-lg font-semibold">
                {won(totals.income)}
              </span>
            </span>
          </span>
          <Note>표 {tables.length}개</Note>
        </span>
      )}
    </SummaryCard>
  );
}

/** 문제집 채점: 가장 최근의 기록 */
function GradeCard({ menu }: { menu: MenuItem }) {
  const sessions = useQuery({
    queryKey: ["study", "sessions"],
    queryFn: api.study.sessions,
    // 채점이 끝나면 서버가 알려 주지만, 연결이 끊겨 있을 때를 대비해 가끔 다시 묻는다
    refetchInterval: (q) => (q.state.data?.some((s) => s.status === "grading") ? 5000 : false),
  });
  const latest = sessions.data?.[0];
  const total = latest ? Object.values(latest.counts).reduce((a, b) => a + b, 0) : 0;
  return (
    <SummaryCard
      menu={menu}
      aside={
        sessions.data &&
        sessions.data.length > 0 && (
          <span className="text-muted-foreground text-sm">기록 {sessions.data.length}개</span>
        )
      }
    >
      {sessions.isPending ? (
        <Pending />
      ) : sessions.isError ? (
        <Note>불러오지 못했습니다</Note>
      ) : !latest ? (
        <Note>아직 채점한 문제집이 없습니다</Note>
      ) : (
        <span className="flex flex-col gap-1">
          <span className="truncate text-sm font-medium">
            {latest.status === "grading"
              ? "채점하는 중"
              : latest.status === "failed"
                ? "채점하지 못했습니다"
                : latest.title || "문제집"}
            {latest.status === "done" && latest.subject && (
              <span className="text-muted-foreground font-normal"> · {latest.subject}</span>
            )}
          </span>
          {latest.status === "grading" ? (
            <span className="text-muted-foreground flex items-center gap-1.5 text-sm">
              <Loader2 className="size-3.5 animate-spin" />
              {latest.imageCount}장 가운데 {latest.pagesDone}장 채점함
            </span>
          ) : latest.status === "failed" ? (
            <span className="text-destructive truncate text-sm">{latest.error}</span>
          ) : total > 0 ? (
            <CountLine counts={latest.counts} />
          ) : (
            <Note>문제를 찾지 못했습니다</Note>
          )}
          <span className="text-muted-foreground text-xs">{studyTime(latest.createdAt)}</span>
        </span>
      )}
    </SummaryCard>
  );
}

/** 책 번역: 가장 최근의 책 */
function BooksCard({ menu }: { menu: MenuItem }) {
  const books = useQuery({
    queryKey: bookKeys.list,
    queryFn: api.books.list,
    refetchInterval: (q) => (q.state.data?.some((b) => b.status === "translating") ? 5000 : false),
  });
  const latest = books.data?.[0];
  return (
    <SummaryCard
      menu={menu}
      aside={
        books.data &&
        books.data.length > 0 && (
          <span className="text-muted-foreground text-sm">책 {books.data.length}권</span>
        )
      }
    >
      {books.isPending ? (
        <Pending />
      ) : books.isError ? (
        <Note>불러오지 못했습니다</Note>
      ) : !latest ? (
        <Note>아직 번역한 책이 없습니다</Note>
      ) : (
        <span className="flex flex-col gap-1">
          <span className="truncate text-sm font-medium">
            {latest.title || (latest.status === "failed" ? "번역하지 못했습니다" : "번역하는 중")}
            {latest.title && latest.language && (
              <span className="text-muted-foreground font-normal"> · {latest.language}</span>
            )}
          </span>
          {latest.status === "translating" ? (
            <span className="text-muted-foreground flex items-center gap-1.5 text-sm">
              <Loader2 className="size-3.5 animate-spin" />
              {latest.pageCount}면 가운데 {latest.pagesDone}면 번역함
            </span>
          ) : latest.status === "failed" ? (
            <span className="text-destructive truncate text-sm">{latest.error}</span>
          ) : (
            <Note>{latest.pageCount}면</Note>
          )}
          <span className="text-muted-foreground text-xs">{studyTime(latest.createdAt)}</span>
        </span>
      )}
    </SummaryCard>
  );
}

/** 책읽기: 가장 최근에 준비한 책 */
function ReadingCard({ menu }: { menu: MenuItem }) {
  const books = useQuery({
    queryKey: ["reading", "list"],
    queryFn: api.readings.list,
    refetchInterval: (q) => (q.state.data?.some((b) => b.status === "preparing") ? 6000 : false),
  });
  const latest = books.data?.[0];
  return (
    <SummaryCard
      menu={menu}
      aside={
        books.data &&
        books.data.length > 0 && (
          <span className="text-muted-foreground text-sm">책 {books.data.length}권</span>
        )
      }
    >
      {books.isPending ? (
        <Pending />
      ) : books.isError ? (
        <Note>불러오지 못했습니다</Note>
      ) : !latest ? (
        <Note>아직 준비한 책이 없습니다</Note>
      ) : (
        <span className="flex flex-col gap-1">
          <span className="truncate text-sm font-medium">
            {latest.title || (latest.status === "failed" ? "준비하지 못했습니다" : "준비하는 중")}
          </span>
          {latest.status === "preparing" ? (
            <span className="text-muted-foreground flex items-center gap-1.5 text-sm">
              <Loader2 className="size-3.5 animate-spin" />
              준비하는 중
            </span>
          ) : latest.status === "failed" ? (
            <span className="text-destructive truncate text-sm">{latest.error}</span>
          ) : (
            <Note>문장 {latest.sentenceCount}개</Note>
          )}
          <span className="text-muted-foreground text-xs">{studyTime(latest.createdAt)}</span>
        </span>
      )}
    </SummaryCard>
  );
}

/** 시간표: 가장 최근에 고친 시간표의 오늘 */
function TimetableCard({ menu }: { menu: MenuItem }) {
  const tables = useQuery({ queryKey: timetableKeys.list, queryFn: api.timetables.list });
  const latest = [...(tables.data ?? [])].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0];
  const today = (new Date().getDay() + 6) % 7;
  const entries = latest?.entries.filter((e) => e.day === today) ?? [];
  const issues = latest ? timetableIssues(latest.entries) : null;
  return (
    <SummaryCard
      menu={menu}
      aside={
        tables.data &&
        tables.data.length > 0 && (
          <span className="text-muted-foreground text-sm">{tables.data.length}개</span>
        )
      }
    >
      {tables.isPending ? (
        <Pending />
      ) : tables.isError ? (
        <Note>불러오지 못했습니다</Note>
      ) : !latest ? (
        <Note>아직 시간표가 없습니다</Note>
      ) : (
        <span className="flex flex-col gap-1">
          <span className="flex items-center gap-2">
            <span className="min-w-0 truncate text-sm font-medium">{latest.title}</span>
            {issues && issues.overlaps.length > 0 && (
              <Badge variant="destructive-light">겹침 {issues.overlaps.length}</Badge>
            )}
          </span>
          {entries.length === 0 ? (
            <Note>오늘({TIMETABLE_DAY_NAMES[today]})은 아무것도 없습니다</Note>
          ) : (
            <>
              {entries.slice(0, 4).map((e) => (
                <span key={e.id} className="flex gap-2 text-sm">
                  <span className="text-muted-foreground shrink-0 tabular-nums">
                    {clockText(e.start)}
                  </span>
                  <span className="truncate">{e.title}</span>
                </span>
              ))}
              {entries.length > 4 && <Note>그 밖에 {entries.length - 4}개</Note>}
            </>
          )}
        </span>
      )}
    </SummaryCard>
  );
}

export function HomePage() {
  const { user } = useAuth();
  const chat = menuOf("chat");
  const ledger = menuOf("ledger");
  const grade = menuOf("grade");
  const books = menuOf("books");
  const reading = menuOf("reading");
  const timetable = menuOf("timetable");
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={<>{user?.name}님, 안녕하세요</>} />
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {chat && <ChatCard menu={chat} myId={user?.id ?? ""} />}
        {ledger && <LedgerCard menu={ledger} />}
        {grade && <GradeCard menu={grade} />}
        {books && <BooksCard menu={books} />}
        {reading && <ReadingCard menu={reading} />}
        {timetable && <TimetableCard menu={timetable} />}
      </ul>
      <p className="text-muted-foreground text-xs">준비하고 있는 메뉴: 메모 · 일정 · 스마트싱스</p>
    </div>
  );
}
