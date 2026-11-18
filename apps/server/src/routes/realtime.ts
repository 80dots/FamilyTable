import type { FastifyInstance } from "fastify";
import fastifyWebsocket from "@fastify/websocket";
import type { ServerEvent } from "@famtable/shared";
import { config } from "../config.js";
import { subscribe } from "../core/events.js";

/**
 * DSM 역방향 프록시는 60초 동안 조용한 연결을 끊는다. 그보다 짧은 간격으로 신호를 보내 연결을 붙잡아 둔다.
 * (역방향 프록시 규칙의 "사용자 지정 머리글"에 WebSocket 을 추가해야 연결 자체가 지나간다)
 */
const PING_INTERVAL_MS = 25_000;

let clients = 0;

export function realtimeClientCount(): number {
  return clients;
}

/** 실시간 연결: 서버의 이벤트(core/events.ts)를 로그인한 클라이언트에 전한다 */
export async function realtimeRoutes(app: FastifyInstance) {
  await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });

  app.get("/api/ws", { websocket: true }, (socket, request) => {
    const user = request.user;
    if (!user) {
      socket.close(4401, "unauthorized");
      return;
    }
    clients++;
    const send = (event: ServerEvent) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
    };
    const now = () => new Date().toISOString();
    send({ type: "hello", userId: user.id, version: config.version, time: now() });

    const unsubscribe = subscribe(({ event, audience }) => {
      if (audience === "all" || audience.includes(user.id)) send(event);
    });
    const timer = setInterval(() => send({ type: "ping", time: now() }), PING_INTERVAL_MS);

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clients--;
      clearInterval(timer);
      unsubscribe();
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);
  });
}
