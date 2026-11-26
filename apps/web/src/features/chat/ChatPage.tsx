import { Link, useParams } from "react-router-dom";
import { Loader2, MessageCircle, RotateCw } from "lucide-react";
import type { ChatRoom } from "@famtable/shared";
import { errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useAuth } from "@/app/auth";
import { Button } from "@/components/ui/button";
import { useChatRooms, useUnread } from "./store";
import { AI_NAME, Avatar, listTimeLabel, previewOf, roomName } from "./parts";
import { Room } from "./Room";

/**
 * 채팅: 대화방 목록과 대화방.
 * 휴대폰에서는 목록(/chat)에서 방을 누르면 방(/chat/<id>)이 화면 전체를 덮는다.
 * 넓은 화면에서는 왼쪽에 목록, 오른쪽에 방을 함께 놓는다.
 */

function RoomRow({
  room,
  active,
  unread,
  myId,
}: {
  room: ChatRoom;
  active: boolean;
  unread: number;
  myId: string;
}) {
  const last = room.lastMessage;
  // 가족 대화방에서는 누가 한 말인지도 적는다
  const who =
    !last || last.deleted
      ? ""
      : last.senderId === myId
        ? "나: "
        : last.senderId === null
          ? `${AI_NAME}: `
          : "";
  return (
    <li>
      <Link
        to={`/chat/${room.id}`}
        aria-current={active ? "page" : undefined}
        className={cn(
          "hover:bg-muted/50 transition-colors flex items-center gap-3 rounded-xl p-3",
          active && "md:bg-accent md:hover:bg-accent",
        )}
      >
        {room.kind === "family" ? (
          <Avatar kind="family" className="size-11" />
        ) : (
          <Avatar id={room.peer?.id ?? ""} name={room.peer?.name ?? ""} className="size-11" />
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate font-medium">{roomName(room)}</span>
            {last && (
              <time dateTime={last.createdAt} className="text-muted-foreground shrink-0 text-xs">
                {listTimeLabel(last.createdAt)}
              </time>
            )}
          </span>
          <span className="flex items-center gap-2">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-sm",
                unread > 0 ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {last ? `${who}${previewOf(last)}` : "아직 나눈 대화가 없습니다"}
            </span>
            {unread > 0 && (
              <span
                aria-label={`읽지 않은 메시지 ${unread}개`}
                className="bg-primary text-primary-foreground flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-xs font-semibold"
              >
                {unread > 99 ? "99+" : unread}
              </span>
            )}
          </span>
        </span>
      </Link>
    </li>
  );
}

export function ChatPage() {
  const { roomId } = useParams();
  const { user } = useAuth();
  const rooms = useChatRooms();
  const unread = useUnread();
  if (!user) return null;

  return (
    <div className="md:flex md:h-full">
      <div
        className={cn(
          "flex-col gap-4 md:flex md:w-80 md:shrink-0 md:overflow-y-auto md:border-r md:p-4",
          // 휴대폰에서 방을 열면 목록은 감춘다 (방이 화면을 덮는다)
          roomId ? "hidden" : "flex",
        )}
      >
        <h1 className="text-2xl font-semibold tracking-tight md:px-2 md:text-xl">채팅</h1>
        {rooms.isPending ? (
          <div role="status" className="text-muted-foreground flex items-center gap-2 p-3 text-sm">
            <Loader2 className="text-primary-ink size-4 animate-spin" />
            불러오는 중입니다
          </div>
        ) : rooms.isError ? (
          <div className="flex flex-col items-start gap-3 p-3">
            <p role="alert" className="text-destructive text-sm">
              {errorMessage(rooms.error)}
            </p>
            <Button variant="outline" size="sm" onClick={() => void rooms.refetch()}>
              <RotateCw />
              다시 불러오기
            </Button>
          </div>
        ) : (
          <ul aria-label="대화방" className="-mx-1 flex flex-col gap-0.5 md:mx-0">
            {rooms.data.map((room) => (
              <RoomRow
                key={room.id}
                room={room}
                active={room.id === roomId}
                unread={unread.of(room)}
                myId={user.id}
              />
            ))}
          </ul>
        )}
        {rooms.data && rooms.data.length === 1 && (
          <p className="text-muted-foreground px-3 text-sm">
            구성원이 들어오면 그 사람과 둘이서 나누는 대화방이 여기에 생깁니다.
          </p>
        )}
      </div>

      {roomId ? (
        // 방을 바꾸면 적던 글과 스크롤 자리를 새로 시작한다
        <Room key={roomId} roomId={roomId} />
      ) : (
        <div className="text-muted-foreground hidden flex-1 flex-col items-center justify-center gap-3 md:flex">
          <MessageCircle />
          <p className="text-sm">왼쪽에서 대화방을 고르세요</p>
        </div>
      )}
    </div>
  );
}
