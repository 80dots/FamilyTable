import { useSyncExternalStore } from "react";
import type { ServerEvent } from "@famtable/shared";

/**
 * 서버와의 실시간 연결 (WebSocket /api/ws). 로그인해 있는 동안 붙어 있고, 끊기면 스스로 다시 붙는다.
 * 서버는 25초마다 신호를 보낸다 (DSM 역방향 프록시가 60초 동안 조용한 연결을 끊는다).
 * 신호가 한동안 오지 않으면 연결이 죽은 것으로 보고 다시 붙는다.
 */
export type RealtimeState = "idle" | "connecting" | "open" | "closed";

const SILENCE_LIMIT_MS = 60_000;
const RETRY_MAX_MS = 30_000;

let state: RealtimeState = "idle";
let socket: WebSocket | null = null;
let wanted = false;
let retry = 0;
let retryTimer: number | undefined;
let lastMessageAt = 0;
const stateListeners = new Set<() => void>();
const eventListeners = new Set<(e: ServerEvent) => void>();

function setState(next: RealtimeState) {
  if (state === next) return;
  state = next;
  stateListeners.forEach((fn) => fn());
}

function connect() {
  window.clearTimeout(retryTimer);
  if (!wanted || socket) return;
  setState("connecting");
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${scheme}://${location.host}/api/ws`);
  socket = ws;
  ws.onopen = () => {
    retry = 0;
    lastMessageAt = Date.now();
    setState("open");
  };
  ws.onmessage = (m) => {
    lastMessageAt = Date.now();
    let event: ServerEvent;
    try {
      event = JSON.parse(String(m.data)) as ServerEvent;
    } catch {
      return;
    }
    eventListeners.forEach((fn) => fn(event));
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    setState("closed");
    if (wanted) {
      retryTimer = window.setTimeout(connect, Math.min(1000 * 2 ** retry, RETRY_MAX_MS));
      retry++;
    }
  };
  ws.onerror = () => ws.close();
}

function drop() {
  const ws = socket;
  socket = null;
  if (ws) {
    ws.onclose = null;
    ws.close();
  }
}

/** 연결이 죽었는지 살피고, 죽었으면 바로 다시 붙는다 */
function check() {
  if (!wanted) return;
  if (socket && state === "open" && Date.now() - lastMessageAt > SILENCE_LIMIT_MS) {
    drop();
    setState("closed");
  }
  if (!socket) {
    retry = 0;
    connect();
  }
}

let installed = false;
function install() {
  if (installed) return;
  installed = true;
  window.setInterval(check, 15_000);
  // 화면으로 돌아왔거나 네트워크가 돌아오면 기다리지 않고 바로 확인한다
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check();
  });
  window.addEventListener("online", check);
}

export function startRealtime() {
  install();
  wanted = true;
  connect();
}

export function stopRealtime() {
  wanted = false;
  window.clearTimeout(retryTimer);
  drop();
  setState("idle");
}

/** 서버 이벤트를 듣는다. 돌려주는 함수를 부르면 그만 듣는다 */
export function onServerEvent(fn: (e: ServerEvent) => void): () => void {
  eventListeners.add(fn);
  return () => eventListeners.delete(fn);
}

export function useRealtimeState(): RealtimeState {
  return useSyncExternalStore(
    (fn) => {
      stateListeners.add(fn);
      return () => stateListeners.delete(fn);
    },
    () => state,
  );
}
