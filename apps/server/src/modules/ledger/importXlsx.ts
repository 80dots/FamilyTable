import {
  LEDGER_CATEGORY_NAME_MAX,
  LEDGER_AMOUNT_MAX,
  LEDGER_COLUMNS,
  LEDGER_DEFAULT_COLUMNS,
  LEDGER_IMPORT_ROWS_MAX,
  LEDGER_TABLE_NAME_MAX,
  LEDGER_TEXT_MAX,
  type LedgerColumn,
  type LedgerImportPreview,
  type LedgerImportRow,
  type LedgerImportTable,
  type LedgerKind,
} from "@famtable/shared";
import { readXlsx, type XlsxCell, type XlsxTable } from "./xlsx.js";

/**
 * Excel 에서 가져오기: Excel 의 표를 가계부의 표로 옮긴다 (아직 만들지는 않는다. 고른 것을 만드는 것은 service 의 importTables).
 * Excel 의 표 하나가 가계부의 표 하나가 된다. 머리글의 이름을 보고 가계부의 어느 열인지 정하고,
 * 가계부에 있는데 Excel 에 없는 열은 비워 둔다.
 */

/** 머리글을 견줄 때: 빈칸과 괄호 안의 말을 떼고 소문자로 */
const norm = (header: string) =>
  header
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .replace(/[\s_·.:/-]+/g, "");

/**
 * 머리글 → 가계부의 열. 먼저 "꼭 맞는 이름"으로 잇고, 남은 열은 "비슷한 이름"으로 잇는다.
 * (참고한 가계부 파일: 카드 표는 "사용내역·설명·금액·유형", 개요 표는 "분류·설명·금액·유형" 인데
 *  개요 표의 유형은 확정/미확정이다. 그래서 "분류"를 "유형"보다 먼저 분류로 잇는다)
 */
const EXACT: [LedgerColumn, RegExp][] = [
  [
    "date",
    /^(날짜|일자|일|사용일|사용일자|이용일|이용일자|이용일시|승인일|승인일자|승인일시|거래일|거래일자|거래일시|결제일|date)$/,
  ],
  ["name", /^(이름|사용내역|내역|항목|사용처|가맹점|가맹점명|거래처|적요|품목|name|item)$/],
  ["memo", /^(내용|설명|메모|비고|상세|memo|note|description)$/],
  ["kind", /^(구분|수입지출|입출금|kind)$/],
  ["category", /^(분류|카테고리|category)$/],
  ["method", /^(결제수단|결제|수단|지불수단|결제방법|카드|method)$/],
  ["amount", /^(금액|가격|사용금액|결제금액|이용금액|지출액|amount|price)$/],
  ["fixed", /^(고정비|고정|fixed)$/],
];
const LOOSE: [LedgerColumn, RegExp][] = [
  ["category", /^(유형|종류|타입|type)$/],
  ["amount", /금액|amount/],
  ["name", /내역|이름|항목|사용처|가맹점/],
  ["memo", /설명|내용|메모|비고/],
  ["date", /날짜|일자/],
  ["category", /분류|카테고리/],
  ["method", /결제|카드/],
];

export type HeaderMap = Partial<Record<LedgerColumn, number>>;

/** 가계부의 열 → Excel 표에서 몇 번째 열인가. taken 은 이미 정해 둔 것 (그 열들은 다시 쓰지 않는다) */
export function mapHeaders(headers: string[], taken: HeaderMap = {}): HeaderMap {
  const out: HeaderMap = { ...taken };
  const used = new Set<number>(Object.values(taken));
  for (const rules of [EXACT, LOOSE])
    for (const [column, re] of rules) {
      if (out[column] !== undefined) continue;
      const at = headers.findIndex((h, i) => !used.has(i) && re.test(norm(h)));
      if (at < 0) continue;
      out[column] = at;
      used.add(at);
    }
  return out;
}

export const text = (v: XlsxCell | undefined, max = LEDGER_TEXT_MAX): string =>
  (v === null || v === undefined ? "" : typeof v === "object" ? v.date : String(v))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/** 금액: 숫자거나 "₩20,400", "(3,000)" 같은 글. 읽지 못하면 null. 음수는 그대로 돌려준다 */
export function amountOf(v: XlsxCell | undefined): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v) : null;
  if (typeof v !== "string") return null;
  const digits = v.replace(/[^\d.-]/g, "");
  if (!/\d/.test(digits)) return null;
  const n = Math.round(Number(digits.replace(/(?!^)-/g, "")));
  if (!Number.isFinite(n)) return null;
  // 회계 표기: 괄호로 싼 수는 음수
  return /^\s*\(.*\)\s*$/.test(v) ? -Math.abs(n) : n;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 날짜: 그 달 안의 날이면 "YYYY-MM-DD", 아니면 null. 날짜 칸, 그 달의 "일"(숫자), "11/5", "5일" 같은 글을 읽는다 */
function dateOf(v: XlsxCell | undefined, yearMonth: string): string | null {
  const [y, m] = yearMonth.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = (d: number) => (Number.isInteger(d) && d >= 1 && d <= last ? `${yearMonth}-${pad(d)}` : null);
  if (v === null || v === undefined || typeof v === "boolean") return null;
  if (typeof v === "object") return v.date.startsWith(`${yearMonth}-`) ? v.date : null;
  if (typeof v === "number") return day(v);
  const s = v.trim();
  let hit = /^(\d{4})[-./년]\s*(\d{1,2})[-./월]\s*(\d{1,2})일?$/.exec(s);
  if (hit) return Number(hit[1]) === y && Number(hit[2]) === m ? day(Number(hit[3])) : null;
  hit = /^(\d{1,2})[-./월]\s*(\d{1,2})일?$/.exec(s);
  if (hit) return Number(hit[1]) === m ? day(Number(hit[2])) : null;
  hit = /^(\d{1,2})일?$/.exec(s);
  return hit ? day(Number(hit[1])) : null;
}

export function kindOf(v: XlsxCell | undefined): LedgerKind | null {
  const s = text(v);
  if (/수입|소득|입금|income/i.test(s)) return "income";
  if (/지출|출금|expense/i.test(s)) return "expense";
  return null;
}

/** 분류가 아니라 처리 상태를 적은 말 (참고한 파일의 개요 표: "유형" 열에 확정·미확정) */
const STATUS_WORD = /^(확정|미확정|예정|완료|미완료|대기|보류|처리|미처리|o|x)$/i;

/**
 * 머리글의 이름만으로는 알 수 없는 것을 칸의 값으로 바로잡는다:
 *  - "분류" 열에 수입·지출만 적혀 있으면 그것은 구분이다 (분류는 남은 열에서 다시 찾는다)
 *  - 분류로 본 열에 확정·미확정 같은 말이 대부분이면 분류가 아니다 (버린다)
 *  - 이름으로 볼 열이 없고 내용(설명) 열만 있으면 그것을 이름으로 쓴다
 */
export function refineMap(table: XlsxTable, first: HeaderMap): HeaderMap {
  let at = { ...first };
  const values = (col: number) => table.rows.map((r) => text(r[col])).filter(Boolean);
  if (at.category !== undefined && at.kind === undefined) {
    const found = values(at.category);
    if (found.length > 0 && found.every((v) => v.length <= 5 && kindOf(v) !== null)) {
      const { category, ...rest } = at;
      at = mapHeaders(table.headers, { ...rest, kind: category });
    }
  }
  if (at.category !== undefined) {
    const found = values(at.category);
    if (found.length > 0 && found.filter((v) => STATUS_WORD.test(v)).length > found.length / 2)
      delete at.category;
  }
  if (at.name === undefined && at.memo !== undefined) {
    at.name = at.memo;
    delete at.memo;
  }
  return at;
}

export const truthy = (v: XlsxCell | undefined) =>
  v === true || (typeof v === "number" ? v !== 0 : /^(o|y|yes|예|네|true|고정|✓|✔|v|○|●)$/i.test(text(v)));

/** Excel 의 표 이름을 가계부의 표 이름으로: 밑줄을 빈칸으로, 복사하며 붙은 끝의 숫자를 뗀다 ("삼성카드_11237" → "삼성카드") */
export function tableName(table: XlsxTable): string {
  const cleaned = table.name
    .replace(/[_\d]+$/, "")
    .replace(/_+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || table.name.trim() || table.sheet.trim() || "가져온 표").slice(0, LEDGER_TABLE_NAME_MAX);
}

/** Excel 의 표 하나를 가계부의 표로 옮긴다. 가계부로 볼 수 없는 것(금액도 이름도 없는 표)은 null */
export function toImportTable(table: XlsxTable, yearMonth: string): LedgerImportTable | null {
  const at = refineMap(table, mapHeaders(table.headers));
  // Excel 의 표가 아니라 시트를 통째로 읽은 것은 금액 열이 있을 때만 가계부로 본다 (통계·차트 시트를 거른다)
  if (at.amount === undefined && (table.name === "" || (at.name === undefined && at.memo === undefined)))
    return null;
  const pick = (cells: XlsxCell[], column: LedgerColumn) =>
    at[column] === undefined ? undefined : cells[at[column]];

  const name = tableName(table);
  const defaultKind: LedgerKind = /수입|소득|급여|income/i.test(`${name} ${table.sheet}`)
    ? "income"
    : "expense";
  const rows: LedgerImportRow[] = [];
  let signed = false;
  for (const cells of table.rows) {
    if (rows.length >= LEDGER_IMPORT_ROWS_MAX) break;
    const raw = amountOf(pick(cells, "amount"));
    const amount = raw === null ? null : Math.min(Math.abs(raw), LEDGER_AMOUNT_MAX);
    const row: LedgerImportRow = {
      date: dateOf(pick(cells, "date"), yearMonth),
      name: text(pick(cells, "name")),
      memo: text(pick(cells, "memo")),
      kind: kindOf(pick(cells, "kind")),
      category: text(pick(cells, "category"), LEDGER_CATEGORY_NAME_MAX),
      method: text(pick(cells, "method")),
      amount,
      fixed: truthy(pick(cells, "fixed")),
    };
    // 미리 만들어 둔 빈 줄(분류만 적혀 있는 줄 등)은 가져오지 않는다
    if (!row.name && !row.memo && (row.amount === null || row.amount === 0)) continue;
    // 음수 금액(취소·환불)은 반대 종류로 적는다: 지출 표의 -5,000 은 수입 5,000 (합계가 맞게)
    if (raw !== null && raw < 0) {
      signed = true;
      const base = row.kind ?? defaultKind;
      row.kind = base === "expense" ? "income" : "expense";
    }
    rows.push(row);
  }
  // 가계부의 표에 둘 열: 기본 열과, Excel 에 있던 열. 음수 금액이 있었으면 구분 열도 둔다
  const mapped = new Set<LedgerColumn>([...LEDGER_DEFAULT_COLUMNS, "amount"]);
  for (const c of LEDGER_COLUMNS) if (at[c] !== undefined) mapped.add(c);
  if (signed) mapped.add("kind");
  return {
    sheet: table.sheet,
    name,
    headers: table.headers.filter(Boolean),
    columns: LEDGER_COLUMNS.filter((c) => mapped.has(c)),
    defaultKind,
    rows,
  };
}

/** Excel 파일을 읽어, 가져올 수 있는 표들을 준다 (시트의 순서대로) */
export function previewXlsx(file: Buffer, yearMonth: string): LedgerImportPreview {
  const tables: LedgerImportTable[] = [];
  for (const t of readXlsx(file)) {
    const mapped = toImportTable(t, yearMonth);
    if (mapped) tables.push(mapped);
  }
  return { tables };
}
