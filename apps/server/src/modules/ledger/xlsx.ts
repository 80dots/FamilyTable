import { inflateRawSync } from "node:zlib";

/**
 * Excel 파일(.xlsx)에서 표를 읽는다. 가계부의 "Excel 에서 가져오기"가 쓴다.
 *
 * .xlsx 는 XML 파일들을 묶은 zip 이다. 필요한 것만 읽는다:
 *  xl/workbook.xml           시트의 이름과 순서
 *  xl/worksheets/sheetN.xml  칸의 값
 *  xl/tables/tableN.xml      "표"(Excel 의 표 기능으로 만든 것)의 이름·범위·머리글
 *  xl/sharedStrings.xml      글 (칸에는 번호만 있다)
 *  xl/styles.xml             숫자 칸이 날짜인지 (표시 형식)
 * 라이브러리를 쓰지 않는다: 읽기만 하면 되고, 가계부에 필요한 것은 표의 글·숫자·날짜뿐이다.
 * 남이 만든 파일이므로 크기를 제한하고, 읽지 못하는 부분은 건너뛴다.
 */

/** 읽을 수 없는 파일. message 는 그대로 사용자에게 보여 준다 */
export class XlsxError extends Error {}

/** 칸의 값. 날짜는 "YYYY-MM-DD" 를 date 에 담는다 */
export type XlsxCell = string | number | boolean | { date: string } | null;

export interface XlsxTable {
  /** 표가 있는 시트의 이름 */
  sheet: string;
  /** 표의 이름. Excel 의 표가 없는 시트를 통째로 읽었으면 빈 글자 */
  name: string;
  /** 머리글 (왼쪽부터). 머리글을 정하지 않고 읽었으면(whole) 비어 있고, 첫 줄부터 rows 에 있다 */
  headers: string[];
  /** 머리글 아래의 줄들 (요약 줄은 뺀다). 줄마다 머리글과 같은 수의 칸 */
  rows: XlsxCell[][];
}

/** 파일 하나를 풀었을 때의 최대 크기 (시트 하나) */
const ENTRY_MAX_BYTES = 40 * 1024 * 1024;
/** 풀어 읽는 것의 합 */
const TOTAL_MAX_BYTES = 120 * 1024 * 1024;
const MAX_SHEETS = 200;
const MAX_TABLES = 1000;
/** 표 하나에서 읽는 줄·열의 수 */
const MAX_ROWS = 5000;
const MAX_COLS = 60;

// ---------------------------------------------------------------------------------------------
// zip
// ---------------------------------------------------------------------------------------------

interface ZipEntry {
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
}

/** zip 의 목록(central directory)을 읽는다: 이름 → 어디에 어떻게 들어 있는가 */
function readZipIndex(buf: Buffer): Map<string, ZipEntry> {
  // 끝에서부터 "목록의 끝" 표시를 찾는다 (뒤에 붙은 설명은 65535 바이트까지)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new XlsxError("Excel 파일(.xlsx)이 아닙니다");
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const entries = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) break;
    const method = buf.readUInt16LE(at + 10);
    const compressedSize = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const extraLength = buf.readUInt16LE(at + 30);
    const commentLength = buf.readUInt16LE(at + 32);
    const offset = buf.readUInt32LE(at + 42);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLength);
    entries.set(name, { method, compressedSize, size, offset });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** zip 안의 파일 하나를 글로 읽는다. 없으면 null */
function makeReader(buf: Buffer) {
  const index = readZipIndex(buf);
  let total = 0;
  return (name: string): string | null => {
    const e = index.get(name);
    if (!e) return null;
    if (e.size > ENTRY_MAX_BYTES) throw new XlsxError("Excel 파일이 너무 큽니다");
    if (e.offset + 30 > buf.length || buf.readUInt32LE(e.offset) !== 0x04034b50)
      throw new XlsxError("Excel 파일을 읽지 못했습니다");
    const start =
      e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
    const data = buf.subarray(start, start + e.compressedSize);
    let out: Buffer;
    try {
      out =
        e.method === 0 ? data : inflateRawSync(data, { maxOutputLength: ENTRY_MAX_BYTES });
    } catch {
      throw new XlsxError("Excel 파일을 읽지 못했습니다");
    }
    if (e.method !== 0 && e.method !== 8) throw new XlsxError("Excel 파일을 읽지 못했습니다");
    total += out.length;
    if (total > TOTAL_MAX_BYTES) throw new XlsxError("Excel 파일이 너무 큽니다");
    return out.toString("utf8");
  };
}

// ---------------------------------------------------------------------------------------------
// XML (정해진 모양의 파일들이라 태그와 속성만 골라 읽는다)
// ---------------------------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(text: string): string {
  return text
    .replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (all, code: string) => {
      if (code.startsWith("#x")) return String.fromCodePoint(parseInt(code.slice(2), 16) || 0xfffd);
      if (code.startsWith("#")) return String.fromCodePoint(parseInt(code.slice(1), 10) || 0xfffd);
      return ENTITIES[code] ?? all;
    })
    // Excel 이 글 안에 적어 두는 제어 문자 표시 (_x000D_ = 줄 바꿈)
    .replace(/_x([0-9a-fA-F]{4})_/g, (_all, hex: string) => {
      const code = parseInt(hex, 16);
      return code === 0x0d || code === 0x0a ? "\n" : code < 0x20 ? "" : String.fromCharCode(code);
    });
}

/** 태그의 속성들 (이름 → 값). 이름의 앞머리(r:id 의 r:)는 그대로 둔다 */
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) out[m[1]!] = decode(m[2]!);
  return out;
}

/** 그 이름의 태그들을 여는 태그(속성)와 안의 글로 내준다. 스스로 닫는 태그(<c/>)는 안의 글이 빈 글자 */
function* elements(xml: string, name: string): Generator<{ open: string; body: string }> {
  const re = new RegExp(`<${name}(?=[\\s/>])([^>]*?)(/>|>([\\s\\S]*?)</${name}>)`, "g");
  for (const m of xml.matchAll(re)) yield { open: m[1] ?? "", body: m[3] ?? "" };
}

/** <t> 들의 글을 이어 붙인다. 읽는 법(후리가나, <rPh>)은 뺀다 */
function textOf(xml: string): string {
  let out = "";
  for (const t of elements(xml.replace(/<rPh[\s\S]*?<\/rPh>/g, ""), "t")) out += decode(t.body);
  return out;
}

// ---------------------------------------------------------------------------------------------
// 칸의 자리와 날짜
// ---------------------------------------------------------------------------------------------

/** "B43" → { col: 1, row: 43 } (열은 0부터, 줄은 1부터) */
function parseRef(ref: string): { col: number; row: number } | null {
  const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/.exec(ref.trim().toUpperCase());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]!) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col: col - 1, row: Number(m[2]) };
}

function parseRange(ref: string) {
  const [a, b] = ref.split(":");
  const from = parseRef(a ?? "");
  const to = parseRef(b ?? a ?? "");
  return from && to ? { from, to } : null;
}

/** Excel 에 처음부터 들어 있는 날짜 표시 형식의 번호 */
const DATE_FORMAT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51,
  52, 53, 54, 55, 56, 57, 58,
]);

/** 표시 형식의 글이 날짜·시각의 것인가 ("yyyy-mm-dd", "m월 d일"). 따옴표와 대괄호 안은 보지 않는다 */
function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
  return /[ymdhs]/i.test(bare) && !/general/i.test(bare);
}

/** styles.xml 에서: 칸의 모양 번호(s) → 날짜인가 */
function dateStyles(xml: string | null): boolean[] {
  if (!xml) return [];
  const custom = new Map<number, boolean>();
  for (const f of elements(xml, "numFmt")) {
    const a = attrs(f.open);
    custom.set(Number(a.numFmtId), isDateFormat(a.formatCode ?? ""));
  }
  const cellXfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? "";
  const out: boolean[] = [];
  for (const xf of elements(cellXfs, "xf")) {
    const id = Number(attrs(xf.open).numFmtId ?? 0);
    out.push(custom.get(id) ?? DATE_FORMAT_IDS.has(id));
  }
  return out;
}

/** Excel 의 날짜 번호(1900년부터의 날수)를 "YYYY-MM-DD" 로. 날짜로 볼 수 없으면 null */
function serialToDate(serial: number, date1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2_958_465) return null;
  // 1899-12-30 이 0 이다 (Excel 이 1900년 2월 29일이 있다고 세는 것까지 맞춘 기준)
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const d = new Date(base + Math.floor(serial) * 86_400_000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------------------------
// 시트와 표
// ---------------------------------------------------------------------------------------------

/** 같은 폴더를 기준으로 한 주소를 zip 안의 이름으로 ("xl/worksheets" + "../tables/table1.xml") */
function resolvePath(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").filter(Boolean);
  for (const p of target.split("/")) {
    if (p === "..") parts.pop();
    else if (p !== "." && p !== "") parts.push(p);
  }
  return parts.join("/");
}

type Grid = Map<number, Map<number, XlsxCell>>;

/** 시트의 칸들을 읽는다: 줄 → 열 → 값 */
function readSheet(xml: string, strings: string[], isDate: boolean[], date1904: boolean): Grid {
  const grid: Grid = new Map();
  let nextRow = 1;
  for (const r of elements(xml, "row")) {
    const rowNo = Number(attrs(r.open).r ?? nextRow);
    nextRow = rowNo + 1;
    let nextCol = 0;
    for (const c of elements(r.body, "c")) {
      const a = attrs(c.open);
      const at = a.r ? parseRef(a.r) : null;
      const col = at?.col ?? nextCol;
      nextCol = col + 1;
      if (col >= 16384) continue;
      const raw = /<v[^>]*>([\s\S]*?)<\/v>/.exec(c.body)?.[1];
      let value: XlsxCell = null;
      if (a.t === "inlineStr") value = textOf(c.body);
      else if (raw === undefined || raw === "") value = null;
      else if (a.t === "s") value = strings[Number(raw)] ?? "";
      else if (a.t === "str") value = decode(raw);
      else if (a.t === "b") value = raw === "1";
      else if (a.t === "e") value = null;
      else if (a.t === "d") value = { date: raw.slice(0, 10) };
      else {
        const n = Number(raw);
        if (!Number.isFinite(n)) value = null;
        else if (isDate[Number(a.s ?? -1)]) {
          const date = serialToDate(n, date1904);
          value = date ? { date } : n;
        } else value = n;
      }
      if (value === null || value === "") continue;
      let row = grid.get(rowNo);
      if (!row) grid.set(rowNo, (row = new Map()));
      row.set(col, value);
    }
  }
  return grid;
}

const cellText = (v: XlsxCell | undefined): string =>
  v === null || v === undefined ? "" : typeof v === "object" ? v.date : String(v).trim();

/** 범위의 줄들을 꺼낸다 */
function sliceRows(grid: Grid, fromRow: number, toRow: number, fromCol: number, toCol: number) {
  const rows: XlsxCell[][] = [];
  for (let r = fromRow; r <= toRow && rows.length < MAX_ROWS; r++) {
    const line = grid.get(r);
    const cells: XlsxCell[] = [];
    for (let c = fromCol; c <= toCol; c++) cells.push(line?.get(c) ?? null);
    rows.push(cells);
  }
  return rows;
}

/**
 * Excel 파일에서 표들을 읽는다 (시트의 순서대로, 시트 안에서는 위에서 아래로·왼쪽에서 오른쪽으로).
 * Excel 의 "표"가 있는 시트는 그 표들을, 표가 없는 시트는 적힌 범위 전체를 표 하나로 본다 (첫 줄이 머리글).
 * whole 이면 표가 없는 시트의 첫 줄을 머리글로 치지 않고 모든 줄을 그대로 준다 (headers 는 비운다):
 * 은행·카드사가 내주는 파일처럼 머리글 위에 제목 줄이 있는 것을 읽을 때 쓴다 (머리글이 어느 줄인지는 부르는 쪽이 정한다)
 */
export function readXlsx(file: Buffer, whole = false): XlsxTable[] {
  if (file.length < 30 || file.readUInt32LE(0) !== 0x04034b50)
    throw new XlsxError("Excel 파일(.xlsx)이 아닙니다");
  const read = makeReader(file);
  const workbook = read("xl/workbook.xml");
  if (!workbook) throw new XlsxError("Excel 파일(.xlsx)이 아닙니다");

  const rels = new Map<string, string>();
  for (const r of elements(read("xl/_rels/workbook.xml.rels") ?? "", "Relationship")) {
    const a = attrs(r.open);
    if (a.Id && a.Target) rels.set(a.Id, resolvePath("xl", a.Target));
  }
  const strings: string[] = [];
  for (const si of elements(read("xl/sharedStrings.xml") ?? "", "si")) strings.push(textOf(si.body));
  const isDate = dateStyles(read("xl/styles.xml"));
  const date1904 = /<workbookPr[^>]*date1904="(1|true)"/.test(workbook);

  const tables: XlsxTable[] = [];
  let sheets = 0;
  for (const s of elements(workbook, "sheet")) {
    if (++sheets > MAX_SHEETS || tables.length >= MAX_TABLES) break;
    const a = attrs(s.open);
    const path = rels.get(a["r:id"] ?? "");
    const sheetName = (a.name ?? "").trim();
    // 차트만 있는 시트 등은 worksheets 밖에 있다
    if (!path || !path.includes("worksheets/")) continue;
    const xml = read(path);
    if (!xml) continue;
    const grid = readSheet(xml, strings, isDate, date1904);
    if (grid.size === 0) continue;

    // 이 시트에 딸린 표들
    const dir = path.slice(0, path.lastIndexOf("/"));
    const file = path.slice(path.lastIndexOf("/") + 1);
    const found: (XlsxTable & { top: number; left: number })[] = [];
    for (const r of elements(read(`${dir}/_rels/${file}.rels`) ?? "", "Relationship")) {
      const ra = attrs(r.open);
      if (!ra.Type?.endsWith("/table") || !ra.Target) continue;
      const tableXml = read(resolvePath(dir, ra.Target));
      const open = tableXml && /<table(?=[\s>])([^>]*)>/.exec(tableXml)?.[1];
      if (!tableXml || !open) continue;
      const ta = attrs(open);
      const range = parseRange(ta.ref ?? "");
      if (!range) continue;
      const toCol = Math.min(range.to.col, range.from.col + MAX_COLS - 1);
      const headerRows = Number(ta.headerRowCount ?? 1);
      const totalsRows = Number(ta.totalsRowCount ?? 0);
      const names: string[] = [];
      for (const c of elements(tableXml, "tableColumn")) names.push((attrs(c.open).name ?? "").trim());
      const headers: string[] = [];
      for (let c = range.from.col; c <= toCol; c++) {
        const i = c - range.from.col;
        // 머리글 줄이 없는 표는 표에 적힌 열 이름을 쓴다
        const shown = headerRows > 0 ? cellText(grid.get(range.from.row)?.get(c)) : "";
        headers.push(shown || names[i] || "");
      }
      found.push({
        sheet: sheetName,
        name: (ta.displayName ?? ta.name ?? "").trim(),
        headers,
        rows: sliceRows(
          grid,
          range.from.row + headerRows,
          range.to.row - totalsRows,
          range.from.col,
          toCol,
        ),
        top: range.from.row,
        left: range.from.col,
      });
    }
    if (found.length > 0) {
      found.sort((x, y) => x.top - y.top || x.left - y.left);
      for (const { top: _top, left: _left, ...t } of found) tables.push(t);
      continue;
    }

    // 표가 없는 시트: 적힌 범위 전체. 첫 줄이 머리글이다
    const rowNos = [...grid.keys()].sort((x, y) => x - y);
    const first = rowNos[0]!;
    if (whole) {
      // 머리글을 정하지 않는다: 앞쪽 줄들에 적힌 열의 범위를 모두 읽는다
      let fromAll = Infinity;
      let toAll = -1;
      for (const no of rowNos.slice(0, 200))
        for (const c of grid.get(no)!.keys()) {
          fromAll = Math.min(fromAll, c);
          toAll = Math.max(toAll, c);
        }
      if (toAll < 0) continue;
      tables.push({
        sheet: sheetName,
        name: "",
        headers: [],
        rows: sliceRows(grid, first, rowNos[rowNos.length - 1]!, fromAll, Math.min(toAll, fromAll + MAX_COLS - 1)),
      });
      continue;
    }
    const cols = [...grid.get(first)!.keys()];
    const fromCol = Math.min(...cols);
    const toCol = Math.min(Math.max(...cols), fromCol + MAX_COLS - 1);
    const headers: string[] = [];
    for (let c = fromCol; c <= toCol; c++) headers.push(cellText(grid.get(first)!.get(c)));
    if (headers.filter(Boolean).length < 2) continue;
    tables.push({
      sheet: sheetName,
      name: "",
      headers,
      rows: sliceRows(grid, first + 1, rowNos[rowNos.length - 1]!, fromCol, toCol),
    });
  }
  return tables;
}
