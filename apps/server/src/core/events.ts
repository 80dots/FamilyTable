import { EventEmitter } from "node:events";
import type { ServerEvent } from "@famtable/shared";

/**
 * 서버 안의 이벤트 버스. 데이터가 바뀌면 모듈이 여기에 알리고, 실시간 연결(routes/realtime.ts)이 받아
 * 클라이언트에 전한다. 푸시 알림과 AI 에이전트도 나중에 같은 버스를 듣는다.
 */

/** 받을 사람: 모두 또는 구성원 id 목록. 비공개 데이터의 이벤트는 반드시 본인 id 만 넣는다 */
export type Audience = "all" | readonly string[];

export interface Published {
  event: ServerEvent;
  audience: Audience;
}

const bus = new EventEmitter();
bus.setMaxListeners(0);

export function publish(event: ServerEvent, audience: Audience = "all") {
  bus.emit("event", { event, audience } satisfies Published);
}

/** 돌려주는 함수를 부르면 듣기를 그만둔다 */
export function subscribe(fn: (p: Published) => void): () => void {
  bus.on("event", fn);
  return () => bus.off("event", fn);
}
