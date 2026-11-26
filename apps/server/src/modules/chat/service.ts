import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  CHAT_IMAGE_MAX_BYTES,
  CHAT_PAGE_SIZE,
  type ChatMessage,
  type ChatMessagePage,
  type ChatRoom,
  type ChatRoomKind,
  type User,
} from "@famtable/shared";
import { config } from "../../config.js";
import { backgroundTasks } from "../../core/background.js";
import { aiEnabled, aiWarm, describeAiError, type AiImage } from "../../core/ai/index.js";
import { publish, type Audience } from "../../core/events.js";
import { newId } from "../../core/id.js";
import { decodeImage, type ImageType } from "../../core/image.js";
import { all, nowIso, one, run, transaction } from "../../db/index.js";
import { answerChat, CHAT_SYSTEM } from "./assistant.js";

/**
 * 채팅: 가족 대화방 하나와, 두 구성원 사이의 대화방.
 *
 * 규칙은 이 파일 한 곳에 둔다:
 *  - 가족 대화방은 하나뿐이고 구성원 모두가 본다. 둘의 대화방은 그 둘만 본다 (남의 방은 "없음"으로 답한다)
 *  - 둘의 대화방은 따로 만들지 않는다: 구성원이 방 목록을 볼 때, 다른 구성원마다 하나씩 있게 해 둔다
 *  - 말에는 보낸 순서대로 커지는 번호(seq)가 있다. 구성원마다 방에서 어디까지 읽었는지를 이 번호로 적는다
 *  - 새 말과 바뀐 말은 chat.message 로 그 방의 구성원에게만 알린다
 *  - 말은 보낸 사람만 지울 수 있다 (AI 비서의 말은 그 방의 누구나). 지우면 글과 사진을 실제로 없앤다
 *  - 사진 파일은 data/chat/<말의 id> 에 둔다 (DB 에는 넣지 않는다)
 *  - "AI 비서에게 묻기"로 보낸 말에는 AI 비서의 답이 달린다. 답은 오래 걸릴 수 있어 "답하는 중"인 말을 먼저 달고
 *    뒤에서 만든다. 다 되면 그 말을 **맨 뒤로 옮겨** 다시 적는다 (그 사이 다른 말이 오갔으면 사람이 뒤늦게 답한 것처럼
 *    아래에 놓이고, 방을 떠나 있던 사람에게는 읽지 않은 말로 세어진다)
 */

/** 사용자가 고칠 수 있는 잘못. message 는 그대로 보여 준다 */
export class ChatError extends Error {
  constructor(
    public status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

const ROOM_NOT_FOUND = "대화방을 찾을 수 없습니다";
const MESSAGE_NOT_FOUND = "메시지를 찾을 수 없습니다";
/** AI 비서에 함께 보내는, 앞서 오간 말의 수 */
const HISTORY_MAX = 30;
/** 이만큼의 최근 말 안에 사진이 있으면 AI 비서에 함께 보낸다 */
const PHOTO_LOOKBACK = 6;

// ---------------------------------------------------------------------------------------------
// 줄과 모양
// ---------------------------------------------------------------------------------------------

interface RoomRow {
  id: string;
  kind: ChatRoomKind;
  pair_key: string;
}

interface MessageRow {
  seq: number;
  id: string;
  room_id: string;
  sender_id: string | null;
  kind: "user" | "ai";
  text: string;
  image_type: ImageType | null;
  image_w: number | null;
  image_h: number | null;
  ask_ai: number;
  status: ChatMessage["status"];
  created_at: string;
  deleted_at: string | null;
}

const ROOM_COLUMNS = "id, kind, pair_key";
const MESSAGE_COLUMNS =
  "seq, id, room_id, sender_id, kind, text, image_type, image_w, image_h, ask_ai, status, created_at, deleted_at";

function toMessage(m: MessageRow): ChatMessage {
  const deleted = m.deleted_at !== null;
  return {
    id: m.id,
    seq: Number(m.seq),
    roomId: m.room_id,
    senderId: m.sender_id,
    text: deleted ? "" : m.text,
    image:
      !deleted && m.image_type && m.image_w && m.image_h
        ? { width: Number(m.image_w), height: Number(m.image_h) }
        : null,
    askedAi: m.ask_ai === 1,
    status: m.status,
    deleted,
    createdAt: m.created_at,
  };
}

function messageById(id: string): MessageRow | undefined {
  return one<MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM chat_messages WHERE id = ?`, id);
}

// ---------------------------------------------------------------------------------------------
// 사진 파일
// ---------------------------------------------------------------------------------------------

function imageDir(): string {
  return path.join(config.dataDir, "chat");
}

/** 말에 붙은 사진의 파일. id 는 서버가 만든 UUID 뿐이지만 경로에 쓰기 전에 모양을 확인한다 */
function imageFile(messageId: string): string {
  if (!/^[0-9a-f-]{36}$/.test(messageId)) throw new ChatError(404, MESSAGE_NOT_FOUND);
  return path.join(imageDir(), messageId);
}

// ---------------------------------------------------------------------------------------------
// 방
// ---------------------------------------------------------------------------------------------

const FAMILY_KEY = "family";
const pairKey = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** 그 이름의 방. 없으면 만든다 */
function roomByKey(key: string, kind: ChatRoomKind): RoomRow {
  const find = () => one<RoomRow>(`SELECT ${ROOM_COLUMNS} FROM chat_rooms WHERE pair_key = ?`, key);
  const row = find();
  if (row) return row;
  run("INSERT OR IGNORE INTO chat_rooms (id, kind, pair_key) VALUES (?, ?, ?)", newId(), kind, key);
  return find()!;
}

/** 방에 든 것으로 적는다. 처음 들어오는 사람은 그때까지의 말을 읽은 것으로 친다 */
function join(roomId: string, userId: string) {
  run(
    `INSERT OR IGNORE INTO chat_members (room_id, user_id, last_read_seq)
     VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) FROM chat_messages WHERE room_id = ?))`,
    roomId,
    userId,
    roomId,
  );
}

/**
 * 가족 대화방에 지금의 구성원을 모두 넣어 둔다 (말을 적기 전에 부른다).
 * 아직 채팅을 열어 보지 않은 사람에게도 이 말부터는 읽지 않은 말로 세어지게 하려는 것이다
 */
function joinEveryone(roomId: string) {
  run(
    `INSERT OR IGNORE INTO chat_members (room_id, user_id, last_read_seq)
     SELECT ?, u.id, (SELECT COALESCE(MAX(seq), 0) FROM chat_messages WHERE room_id = ?)
       FROM users u WHERE u.status = 'active'`,
    roomId,
    roomId,
  );
}

/** 내가 볼 방들이 있게 해 둔다: 가족 대화방과, 다른 구성원마다 둘의 대화방 */
function ensureRooms(user: User): void {
  const family = roomByKey(FAMILY_KEY, "family");
  join(family.id, user.id);
  const mine = new Set(
    all<{ pair_key: string }>(
      `SELECT r.pair_key FROM chat_rooms r JOIN chat_members m ON m.room_id = r.id
        WHERE m.user_id = ? AND r.kind = 'direct'`,
      user.id,
    ).map((r) => r.pair_key),
  );
  const others = all<{ id: string }>("SELECT id FROM users WHERE status = 'active' AND id != ?", user.id);
  const missing = others.filter((o) => !mine.has(pairKey(user.id, o.id)));
  if (missing.length === 0) return;
  transaction(() => {
    for (const other of missing) {
      const room = roomByKey(pairKey(user.id, other.id), "direct");
      join(room.id, user.id);
      join(room.id, other.id);
    }
  });
}

/** 내가 들어 있는 방. 없거나 남의 방이면 404 */
function accessRoom(user: User, roomId: string): RoomRow {
  const room = one<RoomRow>(`SELECT ${ROOM_COLUMNS} FROM chat_rooms WHERE id = ?`, roomId);
  if (!room) throw new ChatError(404, ROOM_NOT_FOUND);
  if (room.kind === "family") {
    join(room.id, user.id);
    return room;
  }
  const member = one("SELECT 1 AS x FROM chat_members WHERE room_id = ? AND user_id = ?", room.id, user.id);
  if (!member) throw new ChatError(404, ROOM_NOT_FOUND);
  return room;
}

/** 그 방의 일을 알릴 사람들 */
function audienceOf(room: RoomRow): Audience {
  // 가족 대화방은 로그인한 모두가 본다
  if (room.kind === "family") return "all";
  return all<{ user_id: string }>("SELECT user_id FROM chat_members WHERE room_id = ?", room.id).map((m) => m.user_id);
}

function notify(room: RoomRow, row: MessageRow) {
  publish({ type: "chat.message", message: toMessage(row) }, audienceOf(room));
}

export function listRooms(user: User): ChatRoom[] {
  ensureRooms(user);
  const rows = all<RoomRow & { last_read_seq: number }>(
    `SELECT r.id, r.kind, r.pair_key, m.last_read_seq FROM chat_rooms r
       JOIN chat_members m ON m.room_id = r.id AND m.user_id = ?`,
    user.id,
  );
  const rooms: ChatRoom[] = [];
  for (const row of rows) {
    const last = one<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM chat_messages WHERE room_id = ? ORDER BY seq DESC LIMIT 1`,
      row.id,
    );
    let peer: ChatRoom["peer"] = null;
    if (row.kind === "direct") {
      const other = one<{ id: string; name: string; status: string }>(
        `SELECT u.id, u.name, u.status FROM chat_members m JOIN users u ON u.id = m.user_id
          WHERE m.room_id = ? AND m.user_id != ?`,
        row.id,
        user.id,
      );
      if (!other) continue;
      // 쓰지 않는 계정과의 방은 나눈 말이 있을 때만 보여 준다
      if (other.status !== "active" && !last) continue;
      peer = { id: other.id, name: other.name, active: other.status === "active" };
    }
    const unread = one<{ c: number }>(
      `SELECT COUNT(*) AS c FROM chat_messages
        WHERE room_id = ? AND seq > ? AND deleted_at IS NULL AND status != 'pending'
          AND (sender_id IS NULL OR sender_id != ?)`,
      row.id,
      row.last_read_seq,
      user.id,
    );
    rooms.push({
      id: row.id,
      kind: row.kind,
      peer,
      lastMessage: last ? toMessage(last) : null,
      unread: Number(unread?.c ?? 0),
    });
  }
  // 가족 대화방이 맨 위, 그 아래는 최근에 말이 오간 방부터, 말이 없는 방은 이름 순으로
  return rooms.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "family" ? -1 : 1;
    const at = a.lastMessage?.seq ?? 0;
    const bt = b.lastMessage?.seq ?? 0;
    if (at !== bt) return bt - at;
    return (a.peer?.name ?? "").localeCompare(b.peer?.name ?? "", "ko");
  });
}

// ---------------------------------------------------------------------------------------------
// 말
// ---------------------------------------------------------------------------------------------

/** 방의 말 한 묶음 (오래된 것부터). before 를 주면 그 번호보다 앞의 것을 준다 */
export function listMessages(user: User, roomId: string, before?: number): ChatMessagePage {
  const room = accessRoom(user, roomId);
  const rows = all<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS} FROM chat_messages
      WHERE room_id = ? AND seq < ? ORDER BY seq DESC LIMIT ${CHAT_PAGE_SIZE + 1}`,
    room.id,
    before ?? Number.MAX_SAFE_INTEGER,
  );
  return {
    messages: rows.slice(0, CHAT_PAGE_SIZE).reverse().map(toMessage),
    hasMore: rows.length > CHAT_PAGE_SIZE,
  };
}

export interface SendInput {
  text: string;
  image?: { data: string; width: number; height: number };
  askAi: boolean;
  now?: string;
}

/**
 * 말을 보낸다. 만든 말들을 돌려준다: 보낸 말 하나, AI 비서에게 물었으면 "답하는 중"인 답까지 둘.
 * (실시간 연결이 끊겨 있어도 보낸 쪽의 화면에는 바로 보이게)
 */
export function sendMessage(user: User, roomId: string, input: SendInput): ChatMessage[] {
  const room = accessRoom(user, roomId);
  if (input.askAi) {
    if (!aiEnabled())
      throw new ChatError(400, "AI 가 꺼져 있습니다. 관리자가 설정 → AI 에서 켤 수 있습니다");
    if (!input.text) throw new ChatError(400, "AI 비서에게 물을 메시지를 적어 주세요");
    const busy = one(
      "SELECT 1 AS x FROM chat_messages WHERE room_id = ? AND status = 'pending' AND deleted_at IS NULL",
      room.id,
    );
    if (busy) throw new ChatError(409, "AI 비서가 앞의 질문에 답하는 중입니다");
  }

  let photo: { data: Buffer; type: ImageType; width: number; height: number } | null = null;
  if (input.image) {
    // "data:image/jpeg;base64," 머리가 붙어 와도 받는다
    const { data, type } = decodeImage(input.image.data, CHAT_IMAGE_MAX_BYTES, (m) => new ChatError(400, m));
    photo = { data, type, width: input.image.width, height: input.image.height };
  }

  const id = newId();
  const answerId = input.askAi ? newId() : null;
  if (photo) {
    fs.mkdirSync(imageDir(), { recursive: true });
    fs.writeFileSync(imageFile(id), photo.data);
  }
  try {
    transaction(() => {
      if (room.kind === "family") joinEveryone(room.id);
      const sent = run(
        `INSERT INTO chat_messages (id, room_id, sender_id, text, image_type, image_w, image_h, ask_ai)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        room.id,
        user.id,
        input.text,
        photo?.type ?? null,
        photo?.width ?? null,
        photo?.height ?? null,
        input.askAi ? 1 : 0,
      );
      // 말을 보냈으면 그 방을 여기까지 본 것이다
      run(
        "UPDATE chat_members SET last_read_seq = ? WHERE room_id = ? AND user_id = ?",
        Number(sent.lastInsertRowid),
        room.id,
        user.id,
      );
      if (answerId)
        run(
          "INSERT INTO chat_messages (id, room_id, sender_id, kind, status) VALUES (?, ?, NULL, 'ai', 'pending')",
          answerId,
          room.id,
        );
    });
  } catch (err) {
    if (photo) fs.rmSync(imageFile(id), { force: true });
    throw err;
  }

  const created = [messageById(id)!, ...(answerId ? [messageById(answerId)!] : [])];
  for (const row of created) notify(room, row);
  if (answerId) inBackground(answerInBackground(room, user, created[0]!, answerId, input.now ?? null));
  return created.map(toMessage);
}

/**
 * 가족 대화방에 그 사람의 말로 적는다. 앱의 다른 기능이 가족에게 알릴 때 쓴다 (가계부의 정산 완료 알림).
 * 여느 말과 같다: 읽지 않은 수에 잡히고, 보낸 사람이 지울 수 있다
 */
export function sendToFamilyRoom(user: User, text: string): ChatMessage {
  const room = roomByKey(FAMILY_KEY, "family");
  return sendMessage(user, room.id, { text, askAi: false })[0]!;
}

/** 말을 지운다 (보낸 사람만, AI 비서의 말은 그 방의 누구나). 글과 사진을 실제로 없앤다 */
export function deleteMessage(user: User, messageId: string): ChatMessage {
  const row = messageById(messageId);
  if (!row) throw new ChatError(404, MESSAGE_NOT_FOUND);
  // 남의 방의 말은 있는지도 알려 주지 않는다
  let room: RoomRow;
  try {
    room = accessRoom(user, row.room_id);
  } catch {
    throw new ChatError(404, MESSAGE_NOT_FOUND);
  }
  if (row.kind === "user" && row.sender_id !== user.id)
    throw new ChatError(403, "내가 보낸 메시지만 지울 수 있습니다");
  if (row.deleted_at === null) {
    run(
      `UPDATE chat_messages
          SET deleted_at = ?, text = '', image_type = NULL, image_w = NULL, image_h = NULL, status = 'done'
        WHERE id = ?`,
      nowIso(),
      row.id,
    );
    fs.rmSync(imageFile(row.id), { force: true });
    notify(room, messageById(row.id)!);
  }
  return toMessage(messageById(row.id)!);
}

/** 방을 seq 번째 말까지 읽었다고 적는다 (뒤로 돌아가지는 않는다) */
export function markRead(user: User, roomId: string, seq: number): void {
  const room = accessRoom(user, roomId);
  const max = Number(
    one<{ m: number }>("SELECT COALESCE(MAX(seq), 0) AS m FROM chat_messages WHERE room_id = ?", room.id)?.m ?? 0,
  );
  const upTo = Math.min(seq, max);
  const r = run(
    "UPDATE chat_members SET last_read_seq = ? WHERE room_id = ? AND user_id = ? AND last_read_seq < ?",
    upTo,
    room.id,
    user.id,
    upTo,
  );
  // 내 다른 기기의 읽지 않은 수도 맞춘다
  if (Number(r.changes) > 0) publish({ type: "chat.read", roomId: room.id }, [user.id]);
}

/** 말에 붙은 사진 파일의 자리와 종류 (그 방에 든 사람만) */
export function getMessageImage(user: User, messageId: string): { file: string; type: ImageType } {
  const row = /^[0-9a-f-]{36}$/.test(messageId) ? messageById(messageId) : undefined;
  if (!row) throw new ChatError(404, MESSAGE_NOT_FOUND);
  try {
    accessRoom(user, row.room_id);
  } catch {
    throw new ChatError(404, MESSAGE_NOT_FOUND);
  }
  if (row.deleted_at !== null || !row.image_type) throw new ChatError(404, "사진을 찾을 수 없습니다");
  const file = imageFile(row.id);
  if (!fs.existsSync(file)) throw new ChatError(404, "사진이 남아 있지 않습니다");
  return { file, type: row.image_type };
}

// ---------------------------------------------------------------------------------------------
// AI 비서
// ---------------------------------------------------------------------------------------------

/** 답이 끝나기를 기다릴 수 있게, 진행 중인 뒷일을 모아 둔다 (테스트에서 쓴다) */
const background = backgroundTasks();
const inBackground = background.run;
export const chatIdle = background.idle;

/** 곧 AI 비서에게 물을 것 같을 때 미리 준비한다 (NAS 방식은 Claude Code 를 띄워 둔다) */
export function chatAiWarm(): void {
  aiWarm(CHAT_SYSTEM);
}

/** 방을 AI 비서에게 설명하는 말 */
function roomWords(room: RoomRow): string {
  const names = (
    room.kind === "family"
      ? all<{ name: string }>("SELECT name FROM users WHERE status = 'active' ORDER BY created_at")
      : all<{ name: string }>(
          `SELECT u.name FROM chat_members m JOIN users u ON u.id = m.user_id
            WHERE m.room_id = ? ORDER BY u.created_at`,
          room.id,
        )
  ).map((u) => u.name);
  return room.kind === "family"
    ? `가족 대화방 (구성원: ${names.join(", ")})`
    : `${names.join("와(과) ")} 둘의 대화방`;
}

/** AI 비서의 답을 뒤에서 만든다. 예외를 밖으로 내지 않는다 */
async function answerInBackground(
  room: RoomRow,
  asker: User,
  question: MessageRow,
  answerId: string,
  now: string | null,
): Promise<void> {
  let text: string;
  let status: "done" | "failed";
  try {
    // 질문 앞의 말들 (지운 말과 답하지 못한 말은 뺀다)
    const earlier = all<MessageRow & { sender_name: string | null }>(
      `SELECT m.seq, m.id, m.room_id, m.sender_id, m.kind, m.text, m.image_type, m.image_w, m.image_h,
              m.ask_ai, m.status, m.created_at, m.deleted_at, u.name AS sender_name
         FROM chat_messages m LEFT JOIN users u ON u.id = m.sender_id
        WHERE m.room_id = ? AND m.seq < ? AND m.deleted_at IS NULL AND m.status = 'done'
        ORDER BY m.seq DESC LIMIT ${HISTORY_MAX}`,
      room.id,
      question.seq,
    ).reverse();
    // 가장 최근에 올라온 사진 한 장: 질문에 붙은 것이 먼저, 없으면 바로 앞의 몇 마디 안에서
    const withPhoto = question.image_type
      ? question
      : earlier
          .slice(-PHOTO_LOOKBACK)
          .reverse()
          .find((m) => m.image_type);
    let image: AiImage | null = null;
    if (withPhoto?.image_type) {
      try {
        image = {
          mediaType: withPhoto.image_type,
          data: (await fsp.readFile(imageFile(withPhoto.id))).toString("base64"),
        };
      } catch {
        /* 사진이 없으면 글만 보고 답한다 */
      }
    }
    text = await answerChat({
      room: roomWords(room),
      now,
      history: earlier.map((m) => ({
        name: m.kind === "ai" ? "AI 비서" : (m.sender_name ?? "(떠난 구성원)"),
        text: m.text,
        photo: m.image_type !== null,
      })),
      asker: asker.name,
      question: question.text,
      image,
    });
    status = "done";
  } catch (err) {
    text = describeAiError(err).slice(0, 400);
    status = "failed";
  }
  try {
    const row = transaction(() => {
      const waiting = messageById(answerId);
      // 기다리는 동안 지웠으면 답을 버린다
      if (!waiting || waiting.deleted_at !== null || waiting.status !== "pending") return null;
      // 답을 맨 뒤로 옮겨 다시 적는다 (새 번호를 받는다)
      run("DELETE FROM chat_messages WHERE id = ?", answerId);
      run(
        "INSERT INTO chat_messages (id, room_id, sender_id, kind, text, status) VALUES (?, ?, NULL, 'ai', ?, ?)",
        answerId,
        room.id,
        text,
        status,
      );
      return messageById(answerId)!;
    });
    if (row) notify(room, row);
  } catch {
    /* DB 를 쓰지 못했다: 서버를 다시 켤 때 recoverChat 이 "답하는 중"을 정리한다 */
  }
}

// ---------------------------------------------------------------------------------------------
// 서버를 켤 때
// ---------------------------------------------------------------------------------------------

/** 서버가 꺼지며 끊긴 AI 비서의 답을 실패로 적는다 (그대로 두면 화면이 끝없이 기다린다). 서버를 켤 때 한 번 부른다 */
export function recoverChat(): void {
  run(
    "UPDATE chat_messages SET status = 'failed', text = ? WHERE status = 'pending'",
    "서버가 다시 시작되어 답하지 못했습니다. 다시 물어봐 주세요",
  );
}
