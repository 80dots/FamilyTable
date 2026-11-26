import type {
  NeisAcademy,
  NeisAcademyFee,
  NeisLesson,
  NeisSchool,
  NeisTestResult,
  NeisTimetable,
} from "@famtable/shared";
import { getSettings } from "../../core/settings.js";

/**
 * 나이스(NEIS) 교육정보 개방 포털 (https://open.neis.go.kr): 전국 학교의 기본 정보와 학급 시간표,
 * 그리고 시도교육청에 등록된 학원과 교습소의 정보.
 * 인증키는 포털에서 무료로 받는다 (없으면 견본으로 다섯 줄만 준다: 한 주의 시간표를 다 받지 못한다).
 * 관리자가 설정 → 학교 시간표 (NEIS) 에 넣는다.
 */

export class NeisError extends Error {}

const BASE = "https://open.neis.go.kr/hub";
const TIMEOUT_MS = 15_000;
const NO_KEY =
  "나이스에서 가져오려면 NEIS 인증키가 있어야 합니다. 관리자가 설정 → 학교 시간표 (NEIS) 에 넣을 수 있습니다";

let fetchImpl: typeof fetch = fetch;
/** 테스트에서 NEIS 를 흉내 낸 것으로 바꿔 끼운다. null 이면 되돌린다 */
export function setNeisFetchForTests(fn: typeof fetch | null) {
  fetchImpl = fn ?? fetch;
}

export function neisEnabled(): boolean {
  return getSettings().neisApiKey.length > 0;
}

type Row = Record<string, string | number | null>;

/**
 * NEIS 에 묻는다. 답은 { <서비스 이름>: [{ head: [{ list_total_count }, { RESULT }] }, { row: [...] }] } 꼴이고,
 * 없거나 틀렸으면 { RESULT: { CODE, MESSAGE } } 만 온다 (INFO-200: 해당하는 데이터가 없습니다)
 */
async function ask(
  service: string,
  params: Record<string, string>,
  key = getSettings().neisApiKey,
): Promise<Row[]> {
  if (!key) throw new NeisError(NO_KEY);
  const query = new URLSearchParams({
    KEY: key,
    Type: "json",
    pIndex: "1",
    pSize: "200",
    ...params,
  });
  let body: unknown;
  try {
    const res = await fetchImpl(`${BASE}/${service}?${query.toString()}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new NeisError(`NEIS 가 답하지 않습니다 (${res.status})`);
    body = await res.json();
  } catch (err) {
    if (err instanceof NeisError) throw err;
    throw new NeisError("NEIS 에 연결하지 못했습니다. 잠시 뒤에 다시 시도하세요");
  }
  const data = body as Record<string, unknown>;
  const result = data.RESULT as { CODE?: string; MESSAGE?: string } | undefined;
  if (result) {
    if (result.CODE === "INFO-200") return [];
    if (result.CODE === "ERROR-290")
      throw new NeisError("NEIS 인증키가 맞지 않습니다. 설정에서 확인하세요");
    throw new NeisError(
      `NEIS: ${String(result.MESSAGE ?? result.CODE ?? "알 수 없는 답").slice(0, 200)}`,
    );
  }
  const parts = data[service];
  if (!Array.isArray(parts)) throw new NeisError("NEIS 의 답을 읽지 못했습니다");
  const rows = (parts as { row?: unknown }[]).find((p) => Array.isArray(p.row))?.row;
  return Array.isArray(rows) ? (rows as Row[]) : [];
}

const text = (v: string | number | null | undefined) => String(v ?? "").trim();

/** 이름으로 학교를 찾는다 (이름의 한 부분이어도 된다) */
export async function neisSchools(name: string): Promise<NeisSchool[]> {
  const rows = await ask("schoolInfo", { SCHUL_NM: name, pSize: "50" });
  return rows
    .map((r) => ({
      office: text(r.ATPT_OFCDC_SC_CODE),
      code: text(r.SD_SCHUL_CODE),
      name: text(r.SCHUL_NM),
      kind: text(r.SCHUL_KND_SC_NM),
      address: text(r.ORG_RDNMA),
    }))
    .filter((s) => s.office && s.code && s.name);
}

/** 학교 종류에 맞는 시간표 서비스 */
function timetableService(kind: string): string {
  if (kind.includes("초등")) return "elsTimetable";
  if (kind.includes("중학")) return "misTimetable";
  if (kind.includes("고등")) return "hisTimetable";
  if (kind.includes("특수")) return "spsTimetable";
  throw new NeisError("시간표를 가져올 수 있는 학교는 초등학교, 중학교, 고등학교, 특수학교입니다");
}

const ymd = (d: Date) =>
  `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
const dashed = (s: string) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;

export interface NeisTimetableQuery {
  office: string;
  code: string;
  kind: string;
  grade: string;
  classNm: string;
  /** 이 날이 든 주의 시간표를 가져온다 (YYYY-MM-DD) */
  date: string;
}

/** 그 반의 한 주(월~금) 시간표. 같은 요일·교시에 과목이 둘이면(선택 과목) "·"로 잇는다 */
export async function neisTimetable(q: NeisTimetableQuery): Promise<NeisTimetable> {
  const day = new Date(`${q.date}T00:00:00Z`);
  if (Number.isNaN(day.getTime())) throw new NeisError("날짜를 확인하세요");
  // 그 주의 월요일 (일요일이면 지난 월요일)
  const monday = new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000);
  const friday = new Date(monday.getTime() + 4 * 86_400_000);
  const rows = await ask(timetableService(q.kind), {
    ATPT_OFCDC_SC_CODE: q.office,
    SD_SCHUL_CODE: q.code,
    GRADE: q.grade,
    CLASS_NM: q.classNm,
    TI_FROM_YMD: ymd(monday),
    TI_TO_YMD: ymd(friday),
  });
  const byCell = new Map<string, NeisLesson>();
  for (const r of rows) {
    const date = text(r.ALL_TI_YMD);
    const period = Number(text(r.PERIO));
    const subject = text(r.ITRT_CNTNT).replace(/^-/, "").slice(0, 40);
    if (!/^\d{8}$/.test(date) || !Number.isInteger(period) || period < 1 || period > 12 || !subject)
      continue;
    const weekday = (new Date(`${dashed(date)}T00:00:00Z`).getUTCDay() + 6) % 7;
    if (weekday > 4) continue;
    const key = `${weekday}:${period}`;
    const had = byCell.get(key);
    if (!had) byCell.set(key, { day: weekday, period, subject });
    else if (!had.subject.split("·").includes(subject))
      had.subject = `${had.subject}·${subject}`.slice(0, 40);
  }
  return {
    from: dashed(ymd(monday)),
    to: dashed(ymd(friday)),
    lessons: [...byCell.values()].sort((a, b) => a.day - b.day || a.period - b.period),
  };
}

export interface NeisAcademyQuery {
  /** 시도교육청 코드 */
  office: string;
  /** 행정구역의 이름 ("강남구"). 비어 있으면 그 교육청의 모든 곳에서 찾는다 */
  zone: string;
  /** 학원 이름 (한 부분이어도 된다) */
  name: string;
}

/** 한 번에 내주는 학원의 수 */
const ACADEMIES_MAX = 50;
/** 학원 하나에 내주는 수강료의 수 */
const FEES_MAX = 12;

/** "수학:540000, 영어:400000" 꼴의 글을 수강료의 목록으로. 같은 것은 한 번만 둔다 */
function parseFees(raw: string): NeisAcademyFee[] {
  const fees: NeisAcademyFee[] = [];
  for (const part of raw.split(",")) {
    const at = part.lastIndexOf(":");
    if (at < 0) continue;
    const name = part.slice(0, at).trim().slice(0, 40);
    const fee = Number(part.slice(at + 1).trim());
    if (!name || !Number.isFinite(fee) || fee <= 0) continue;
    if (!fees.some((f) => f.name === name && f.fee === fee)) fees.push({ name, fee });
  }
  return fees;
}

/**
 * 이름으로 학원과 교습소를 찾는다 (나이스의 "학원교습소정보"). 문을 연 곳만 내준다.
 * 나이스가 주는 것은 이름, 분야와 과정, 주소, 전화, (공개한 곳의) 수강료다: 수업하는 요일과 시각은 없다.
 * 한 학원이 과정마다 여러 줄로 올 수 있어, 지정 번호가 같은 줄은 하나로 모은다
 */
export async function neisAcademies(q: NeisAcademyQuery): Promise<NeisAcademy[]> {
  const rows = await ask("acaInsTiInfo", {
    ATPT_OFCDC_SC_CODE: q.office,
    ACA_NM: q.name,
    ...(q.zone ? { ADMST_ZONE_NM: q.zone } : {}),
    pSize: "100",
  });
  const byId = new Map<string, NeisAcademy>();
  for (const r of rows) {
    const id = text(r.ACA_ASNUM);
    const name = text(r.ACA_NM);
    if (!id || !name || text(r.REG_STTUS_NM) !== "개원") continue;
    const courses = text(r.LE_CRSE_LIST_NM) || text(r.LE_CRSE_NM);
    const fees = text(r.THCC_OTHBC_YN) === "N" ? [] : parseFees(text(r.PSNBY_THCC_CNTNT));
    const had = byId.get(id);
    if (had) {
      if (courses && !had.courses.split(", ").includes(courses))
        had.courses = [had.courses, courses].filter(Boolean).join(", ").slice(0, 200);
      for (const f of fees)
        if (!had.fees.some((x) => x.name === f.name && x.fee === f.fee)) had.fees.push(f);
      had.fees = had.fees.slice(0, FEES_MAX);
      continue;
    }
    // 전화번호를 등록하지 않은 곳은 0 으로 채운 번호가 온다
    const phone = text(r.FA_TELNO);
    byId.set(id, {
      office: text(r.ATPT_OFCDC_SC_CODE),
      id,
      name: name.slice(0, 100),
      kind: text(r.ACA_INSTI_SC_NM),
      zone: text(r.ADMST_ZONE_NM),
      realm: text(r.REALM_SC_NM),
      courses: courses.slice(0, 200),
      address: (text(r.FA_RDNMA) + text(r.FA_RDNDA)).slice(0, 200),
      phone: /0000-0000$/.test(phone) ? "" : phone,
      fees: fees.slice(0, FEES_MAX),
    });
  }
  return [...byId.values()].slice(0, ACADEMIES_MAX);
}

/** 인증키가 맞는지 확인한다 (학교 하나를 찾아 본다) */
export async function neisTest(): Promise<NeisTestResult> {
  try {
    await ask("schoolInfo", { SCHUL_NM: "초등학교", pSize: "1" });
    return { ok: true, message: "NEIS 에 연결했습니다" };
  } catch (err) {
    return { ok: false, message: err instanceof NeisError ? err.message : "확인하지 못했습니다" };
  }
}
