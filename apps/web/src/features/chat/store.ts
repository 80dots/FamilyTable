import { useSyncExternalStore } from "react";
import { useQuery, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import type { ChatMessage, ChatMessagePage, ChatRoom, ServerEvent } from "@famtable/shared";
import { api } from "@/lib/api";

/**
 * 채팅 화면이 함께 쓰는 것: 받아 둔 방 목록과 말(TanStack Query 의 캐시)을 서버의 알림으로 고치는 일,
 * 그리고 지금 열어 보고 있는 방이 무엇인지.
 */

export const chatKeys = {
  rooms: ["chat", "rooms"] as const,
  messages: (roomId: string) => ["chat", "messages", roomId] as const,
};

/** 방의 말들: 묶음(page)의 목록. 첫 묶음이 가장 새 것이고, 뒤로 갈수록 오래된 것이다 */
export type ChatPages = InfiniteData<ChatMessagePage, number | undefined>;

/** 받아 둔 묶음들을 한 줄로 편다 (오래된 것부터, 겹친 것은 하나로) */
export function flattenMessages(data: InfiniteData<ChatMessagePage, unknown> | undefined): ChatMessage[] {
  if (!data) return [];
  const byId = new Map<string, ChatMessage>();
  for (const page of data.pages) for (const m of page.messages) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * 받은 말을 그 방의 받아 둔 말에 넣는다. 이미 있는 말이면 바꾼다 (지웠다, AI 비서가 답을 마쳤다).
 * 그 방을 아직 받아 두지 않았으면 아무것도 하지 않는다 (열 때 서버에서 받는다)
 */
export function putMessages(qc: QueryClient, roomId: string, incoming: ChatMessage[]) {
  qc.setQueryData<ChatPages>(chatKeys.messages(roomId), (data) => {
    const newest = data?.pages[0];
    if (!data || !newest) return data;
    let pages = data.pages;
    for (const message of incoming) {
      let placed = false;
      pages = pages.map((page) => {
        const at = page.messages.findIndex((m) => m.id === message.id);
        if (at < 0) return page;
        // 번호가 그대로면 제자리에서 바꾼다. 번호가 바뀌었으면(AI 비서의 답은 다 되면 맨 뒤로 간다) 빼고 아래에서 다시 넣는다
        if (page.messages[at]!.seq === message.seq) {
          placed = true;
          return { ...page, messages: page.messages.map((m, i) => (i === at ? message : m)) };
        }
        return { ...page, messages: page.messages.filter((m) => m.id !== message.id) };
      });
      if (placed) continue;
      // 받아 둔 것보다 앞의 말이면 아직 받지 않은 묶음의 것이다 → 넣지 않는다
      const oldest = pages[0]!.messages[0];
      if (oldest && message.seq < oldest.seq) continue;
      pages = [
        { ...pages[0]!, messages: [...pages[0]!.messages, message].sort((a, b) => a.seq - b.seq) },
        ...pages.slice(1),
      ];
    }
    return { ...data, pages };
  });
}

/** 서버의 채팅 알림을 받아 둔 것에 반영한다 (AppShell 이 부른다) */
export function applyChatEvent(qc: QueryClient, event: ServerEvent) {
  if (event.type === "chat.message") {
    putMessages(qc, event.message.roomId, [event.message]);
    void qc.invalidateQueries({ queryKey: chatKeys.rooms });
  } else if (event.type === "chat.read") {
    void qc.invalidateQueries({ queryKey: chatKeys.rooms });
  }
}

export function useChatRooms() {
  return useQuery({ queryKey: chatKeys.rooms, queryFn: api.chat.rooms });
}

// ---- 지금 열어 보고 있는 방 ----
// 그 방에 온 말은 오자마자 읽은 것으로 적는다. 그 사이에 메뉴의 "읽지 않은 수"가 잠깐 올랐다 내리지 않게,
// 열어 보고 있는 방의 수는 세지 않는다.

let activeRoom: string | null = null;
const listeners = new Set<() => void>();

export function setActiveRoom(roomId: string | null) {
  if (activeRoom === roomId) return;
  activeRoom = roomId;
  listeners.forEach((fn) => fn());
}

function useActiveRoom(): string | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => activeRoom,
  );
}

/** 화면에 보여 줄 읽지 않은 수: 열어 보고 있는 방은 0 으로 본다 */
export function useUnread(): { total: number; of: (room: ChatRoom) => number } {
  const active = useActiveRoom();
  const rooms = useChatRooms().data ?? [];
  const of = (room: ChatRoom) => (room.id === active ? 0 : room.unread);
  return { total: rooms.reduce((sum, r) => sum + of(r), 0), of };
}
