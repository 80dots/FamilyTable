import type {
  AddLoanPayment,
  CreateAsset,
  CreateLoan,
  LedgerAsset,
  LedgerAssetMember,
  MolitSettingsPatch,
  NetWorthStatsView,
  MolitSettingsView,
  MolitTestResult,
  RealEstateSearch,
  StockSearchItem,
  RealEstateDealsView,
  LedgerLoan,
  PatchAsset,
  PatchLoan,
  AddTimetableEntries,
  CreateTimetable,
  NeisAcademy,
  NeisSchool,
  NeisSettingsPatch,
  NeisSettingsView,
  NeisTestResult,
  NeisTimetable,
  PatchTimetableRef,
  Timetable,
  TimetableAssistResult,
  TimetableEntryInput,
  TimetableRef,
  AiSettingsPatch,
  AiSettingsView,
  AiTestResult,
  AskStudy,
  AuthStatus,
  Book,
  BookLayout,
  BookSummary,
  BookWordNote,
  Reading,
  ReadingHeard,
  ReadingSummary,
  ChangePassword,
  ChatMessage,
  ChatMessagePage,
  ChatRoom,
  CreateBook,
  CreateCategory,
  CreatedInvite,
  CreateInvite,
  CreateLedgerRow,
  CreateLedgerTable,
  Credentials,
  ExplainBookWord,
  FamilyLedgerView,
  FishBalance,
  FishSettingsPatch,
  FishSettingsView,
  FishTestResult,
  HealthResponse,
  Invite,
  InviteInfo,
  LedgerAssistInput,
  LedgerAssistResult,
  LedgerAdvice,
  LedgerAutocomplete,
  LedgerClassifyResult,
  LedgerImportInput,
  LedgerFillFileType,
  LedgerFillPreview,
  LedgerFillResult,
  LedgerFillRowsInput,
  LedgerImportPreview,
  LedgerImportResult,
  LedgerMethod,
  LedgerResetItem,
  LedgerResetResult,
  LedgerResetScope,
  LedgerTrend,
  LedgerCategory,
  LedgerMonthView,
  LedgerRow,
  LedgerRowPatch,
  LedgerTable,
  MemberPatch,
  PatchCategory,
  PatchLedgerTable,
  SendChat,
  StudyProfile,
  StudySession,
  StudySessionSummary,
  SttResult,
  SystemInfo,
  TtsLang,
  User,
} from "@famtable/shared";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function parseJson(text: string): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    /* JSON 이 아닌 응답 (프록시 오류 페이지 등) */
    return null;
  }
}

/** 요청을 보낸다. 실패한 응답은 서버가 적어 준 이유를 담은 ApiError 로 던진다 */
async function send(url: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "same-origin", ...init });
  } catch {
    throw new ApiError(0, "서버에 연결할 수 없습니다");
  }
  if (!res.ok) {
    const data = parseJson(await res.text());
    const message =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : `요청에 실패했습니다 (${res.status})`;
    throw new ApiError(res.status, message);
  }
  return res;
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await send(url, {
    method,
    headers:
      body !== undefined
        ? { "Content-Type": "application/json", Accept: "application/json" }
        : { Accept: "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return parseJson(await res.text()) as T;
}

const enc = encodeURIComponent;

export const api = {
  health: () => req<HealthResponse>("GET", "/api/health"),
  auth: {
    status: () => req<AuthStatus>("GET", "/api/auth/status"),
    setup: (c: Credentials) => req<User>("POST", "/api/auth/setup", c),
    login: (c: Credentials) => req<User>("POST", "/api/auth/login", c),
    logout: () => req<{ ok: true }>("POST", "/api/auth/logout"),
    changePassword: (b: ChangePassword) => req<{ ok: true }>("POST", "/api/auth/password", b),
  },
  invites: {
    info: (token: string) => req<InviteInfo>("GET", `/api/invites/${enc(token)}`),
    accept: (token: string, c: Credentials) =>
      req<User>("POST", `/api/invites/${enc(token)}/accept`, c),
  },
  members: {
    list: () => req<User[]>("GET", "/api/members"),
  },
  ledger: {
    categories: () => req<LedgerCategory[]>("GET", "/api/ledger/categories"),
    createCategory: (b: CreateCategory) => req<LedgerCategory>("POST", "/api/ledger/categories", b),
    updateCategory: (id: string, b: PatchCategory) =>
      req<LedgerCategory>("PATCH", `/api/ledger/categories/${enc(id)}`, b),
    month: (ym: string) => req<LedgerMonthView>("GET", `/api/ledger/months/${enc(ym)}`),
    /** 이 달의 정산 완료 알림을 가족에게 보낸다 */
    settleMonth: (ym: string) =>
      req<LedgerMonthView>("POST", `/api/ledger/months/${enc(ym)}/settle`),
    /** 표가 없는 달에 지난달 표를 가져온다 (고정비 줄만 내용까지) */
    /** 가계부를 초기화한다 (되돌릴 수 없다). confirm 은 화면에서 손으로 적은 말 "초기화" */
    reset: (scope: LedgerResetScope, confirm: string, items: LedgerResetItem[]) =>
      req<LedgerResetResult>("POST", "/api/ledger/reset", { scope, confirm, items }),
    importPrevious: (ym: string) =>
      req<LedgerMonthView>("POST", `/api/ledger/months/${enc(ym)}/import-previous`),
    createTable: (b: CreateLedgerTable) => req<LedgerTable>("POST", "/api/ledger/tables", b),
    updateTable: (id: string, b: PatchLedgerTable) =>
      req<LedgerTable>("PATCH", `/api/ledger/tables/${enc(id)}`, b),
    deleteTable: (id: string) => req<{ ok: true }>("DELETE", `/api/ledger/tables/${enc(id)}`),
    /** 표 병합: sourceId 표의 줄을 targetId 표의 끝에 붙인다. deleteSource 면 줄을 내준 표를 지운다 */
    mergeTable: (targetId: string, sourceId: string, deleteSource: boolean) =>
      req<LedgerMonthView>("POST", `/api/ledger/tables/${enc(targetId)}/merge`, {
        sourceId,
        deleteSource,
      }),
    /** beforeRowId 를 주면 그 줄 위에 끼워 넣고, 없으면 맨 아래에 붙인다 */
    createRow: (tableId: string, b: CreateLedgerRow) =>
      req<LedgerRow>("POST", `/api/ledger/tables/${enc(tableId)}/rows`, b),
    /** 바꿀 칸만 보낸다 */
    updateRow: (id: string, b: LedgerRowPatch) =>
      req<LedgerRow>("PATCH", `/api/ledger/rows/${enc(id)}`, b),
    deleteRow: (id: string) => req<{ ok: true }>("DELETE", `/api/ledger/rows/${enc(id)}`),
    family: (ym: string) => req<FamilyLedgerView>("GET", `/api/ledger/family/${enc(ym)}`),
    /** 통합 가계부의 분류별 월별 추이: 이 달까지 열두 달의 지출 */
    /** 통계의 분류별 월별 추이: 시작 달부터 끝 달까지 (둘 다 넣는다) */
    familyTrend: (from: string, to: string) =>
      req<LedgerTrend>("GET", `/api/ledger/family/trend?from=${enc(from)}&to=${enc(to)}`),
    /** 대출 (내 것만). 월 원리금과 회차표는 화면이 공용 함수로 계산한다 */
    loans: () => req<LedgerLoan[]>("GET", "/api/ledger/loans"),
    createLoan: (b: CreateLoan) => req<LedgerLoan>("POST", "/api/ledger/loans", b),
    updateLoan: (id: string, b: PatchLoan) => req<LedgerLoan>("PATCH", `/api/ledger/loans/${enc(id)}`, b),
    deleteLoan: (id: string) => req<{ ok: true }>("DELETE", `/api/ledger/loans/${enc(id)}`),
    /** 납입 내역에 한 줄을 더한다: 날짜와 낸 원리금, 또는 가계부의 줄(분류 '원리금') */
    addLoanPayment: (id: string, b: AddLoanPayment) =>
      req<LedgerLoan>("POST", `/api/ledger/loans/${enc(id)}/payments`, b),
    /** 납입 내역에서 뺀다 (가계부 줄에서 온 것이면 잇기만 끊는다) */
    deleteLoanPayment: (id: string, paymentId: string) =>
      req<LedgerLoan>("DELETE", `/api/ledger/loans/${enc(id)}/payments/${enc(paymentId)}`),
    /** 자산 (내 것만) */
    assets: () => req<LedgerAssetMember[]>("GET", "/api/ledger/assets"),
    createAsset: (b: CreateAsset) => req<LedgerAsset>("POST", "/api/ledger/assets", b),
    updateAsset: (id: string, b: PatchAsset) => req<LedgerAsset>("PATCH", `/api/ledger/assets/${enc(id)}`, b),
    deleteAsset: (id: string) => req<{ ok: true }>("DELETE", `/api/ledger/assets/${enc(id)}`),
    /** 부동산의 최근 1년 실거래 (같은 단지 · 같은 전용면적) */
    assetDeals: (id: string) => req<RealEstateDealsView>("GET", `/api/ledger/assets/${enc(id)}/deals`),
    /** 주식 종목 찾기: 종목명 또는 종목코드 (최근 종가와 함께) */
    stocks: (q: string, type: "stock" | "crypto" = "stock") =>
      req<StockSearchItem[]>("GET", `/api/ledger/stocks?${new URLSearchParams({ q, type }).toString()}`),
    /** 순자산 통계 (전국 비교)와 AI 분석의 상태 */
    netWorth: () => req<NetWorthStatsView>("GET", "/api/ledger/net-worth"),
    /** AI 가 통계를 찾아 숫자를 바꾼다 (뒤에서 돈다) */
    researchNetWorth: () => req<NetWorthStatsView>("POST", "/api/ledger/net-worth/research"),
    resetNetWorth: () => req<NetWorthStatsView>("POST", "/api/ledger/net-worth/reset"),
    realEstateStatus: () => req<{ enabled: boolean }>("GET", "/api/ledger/real-estate/status"),
    /** 단지 찾기: 시군구 코드와 단지명 또는 도로명 주소 (주소에 시군구가 있으면 시군구 코드는 없어도 된다) */
    complexes: (lawdCd: string, q: string) =>
      req<RealEstateSearch>(
        "GET",
        `/api/ledger/real-estate/complexes?${new URLSearchParams({ lawdCd, q }).toString()}`,
      ),
    /** 결제수단 프리셋 (가족이 함께 쓴다) */
    methods: () => req<LedgerMethod[]>("GET", "/api/ledger/methods"),
    createMethod: (name: string) => req<LedgerMethod>("POST", "/api/ledger/methods", { name }),
    deleteMethod: (id: string) => req<{ ok: true }>("DELETE", `/api/ledger/methods/${enc(id)}`),
    /** 이름·내용 칸의 자동 완성에 쓸, 내가 전에 적은 값들 */
    autocomplete: () => req<LedgerAutocomplete>("GET", "/api/ledger/autocomplete"),
    /** 말로 적은 글을 줄의 제안으로 바꾼다 (AI). 표에는 아무것도 적지 않는다 */
    assist: (b: LedgerAssistInput) => req<LedgerAssistResult>("POST", "/api/ledger/assist", b),
    assistWarm: () => req<{ ok: true }>("POST", "/api/ledger/assist/warm"),
    /** 이 달의 내 표에서 비어 있는 분류를 AI 가 채운다. 답을 기다린다 (수십 초) */
    classify: (ym: string) =>
      req<LedgerClassifyResult>("POST", `/api/ledger/months/${enc(ym)}/ai/classify`),
    /** 이 달의 내 가계부를 보고 AI 가 조언한다. 답을 기다린다 (수십 초) */
    advice: (ym: string) => req<LedgerAdvice>("POST", `/api/ledger/months/${enc(ym)}/ai/advice`),
    /** Excel 파일을 읽어 가져올 수 있는 표들을 받는다 (아무것도 만들지 않는다). 파일은 본문에 그대로 싣는다 */
    importFile: async (ym: string, file: Blob): Promise<LedgerImportPreview> => {
      const res = await send(`/api/ledger/import/file?ym=${enc(ym)}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream", Accept: "application/json" },
        body: file,
      });
      return (await res.json()) as LedgerImportPreview;
    },
    /** 공유 링크(OneDrive)의 Excel 파일을 서버가 받아 읽는다 */
    importLink: (ym: string, url: string) =>
      req<LedgerImportPreview>("POST", "/api/ledger/import/link", { yearMonth: ym, url }),
    /** 고른 표들을 그 달에 만든다 */
    importTables: (b: LedgerImportInput) =>
      req<LedgerImportResult>("POST", "/api/ledger/import", b),
    /**
     * 표에 가져오기: Excel 이나 CSV 파일을 읽어 이 표에 넣을 줄들을 받는다 (아무것도 넣지 않는다).
     * 파일에 표가 여럿이면 목록만 온다: 고른 것의 번호를 source 에 넣어 다시 부른다. AI 의 답을 기다린다 (수십 초)
     */
    fillFile: async (
      tableId: string,
      type: LedgerFillFileType,
      file: Blob,
      source?: number,
    ): Promise<LedgerFillPreview> => {
      const res = await send(
        `/api/ledger/tables/${enc(tableId)}/fill/file?type=${type}${source === undefined ? "" : `&source=${source}`}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream", Accept: "application/json" },
          body: file,
        },
      );
      return (await res.json()) as LedgerFillPreview;
    },
    /** 표에 가져오기: 이미지들(base64)을 AI 가 읽어 넣을 줄들을 준다. 답을 기다린다 (몇 분까지) */
    fillImages: (tableId: string, images: string[]) =>
      req<LedgerFillPreview>("POST", `/api/ledger/tables/${enc(tableId)}/fill/images`, { images }),
    /** 미리 본 줄들을 표의 아래에 넣는다 */
    fillRows: (tableId: string, b: LedgerFillRowsInput) =>
      req<LedgerFillResult>("POST", `/api/ledger/tables/${enc(tableId)}/fill`, b),
  },
  ai: {
    status: () => req<{ enabled: boolean }>("GET", "/api/ai/status"),
  },
  /** 음성 (Fish Audio): 글 읽어 주기, 말 받아 적기 */
  voice: {
    status: () => req<{ enabled: boolean }>("GET", "/api/voice/status"),
    /** 글을 읽은 소리 (MP3) */
    tts: async (text: string, lang: TtsLang = "ko"): Promise<Blob> => {
      const res = await send("/api/voice/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(lang === "ko" ? { text } : { text, lang }),
      });
      return res.blob();
    },
    /** 녹음을 글로 받아 적는다. 녹음은 본문에 그대로 싣는다 */
    stt: async (recording: Blob): Promise<SttResult> => {
      const res = await send("/api/voice/stt", {
        method: "POST",
        headers: { "Content-Type": recording.type || "audio/webm", Accept: "application/json" },
        body: recording,
      });
      return (await res.json()) as SttResult;
    },
  },
  /** 학습: 문제집 사진 채점 */
  study: {
    /** 내 학습 설정 (학습 연령) */
    profile: () => req<StudyProfile>("GET", "/api/study/profile"),
    setProfile: (b: StudyProfile) => req<StudyProfile>("PUT", "/api/study/profile", b),
    sessions: () => req<StudySessionSummary[]>("GET", "/api/study/sessions"),
    session: (id: string) => req<StudySession>("GET", `/api/study/sessions/${enc(id)}`),
    /**
     * 문제 사진들(base64, 채점할 순서대로)을 올려 채점을 시작한다. 바로 "채점 중"인 기록이 돌아온다.
     * passages 는 지문 사진들 (채점하지 않고 참고만 한다)
     */
    create: (images: string[], passages: string[] = []) =>
      req<StudySession>("POST", "/api/study/sessions", { images, passages }),
    regrade: (id: string) => req<StudySession>("POST", `/api/study/sessions/${enc(id)}/regrade`),
    /** page 번째(1부터) 사진만 다시 채점한다 */
    regradePage: (id: string, page: number) =>
      req<StudySession>("POST", `/api/study/sessions/${enc(id)}/pages/${page}/regrade`),
    remove: (id: string) => req<{ ok: true }>("DELETE", `/api/study/sessions/${enc(id)}`),
    /** 문제에 대해 묻는다. 바로 "답하는 중"인 답이 달려 돌아온다 */
    ask: (problemId: string, b: AskStudy) =>
      req<StudySession>("POST", `/api/study/problems/${enc(problemId)}/ask`, b),
    /** index 번째(0부터) 사진의 주소 */
    imageUrl: (id: string, index = 0) => `/api/study/sessions/${enc(id)}/images/${index}`,
    /** index 번째(0부터) 지문 사진의 주소 */
    passageUrl: (id: string, index: number) => `/api/study/sessions/${enc(id)}/passages/${index}`,
  },
  /** 책 번역: 책 사진을 한국어로 옮기고 낱말을 설명한다. 면의 번호(page)는 1부터 */
  books: {
    list: () => req<BookSummary[]>("GET", "/api/books"),
    get: (id: string) => req<Book>("GET", `/api/books/${enc(id)}`),
    /** 면들(사진과, 사진에서 찾은 낱말들)을 올려 번역을 시작한다. 바로 "번역 중"인 책이 돌아온다 */
    create: (b: CreateBook) => req<Book>("POST", "/api/books", b),
    remove: (id: string) => req<{ ok: true }>("DELETE", `/api/books/${enc(id)}`),
    /** 면의 사진에서 글이 놓인 모양: 기운 각, 글줄, 낱말과 그 자리 (바뀌지 않는다) */
    layout: (id: string, page: number) =>
      req<BookLayout>("GET", `/api/books/${enc(id)}/pages/${page}/layout`),
    /** 한 면만 다시 번역한다 */
    retranslate: (id: string, page: number) =>
      req<Book>("POST", `/api/books/${enc(id)}/pages/${page}/translate`),
    /** 낱말 하나의 설명. AI 의 답을 기다린다 (수 초~수십 초) */
    explain: (id: string, page: number, b: ExplainBookWord) =>
      req<BookWordNote>("POST", `/api/books/${enc(id)}/pages/${page}/explain`, b),
    imageUrl: (id: string, page: number) => `/api/books/${enc(id)}/pages/${page}/image`,
    /** 곧 낱말을 누를 것 같을 때 미리 준비하게 한다 */
    aiWarm: () => req<{ ok: true }>("POST", "/api/books/ai/warm"),
  },
  /** 책읽기: 책의 면들을 올려 글·번역·소리를 준비하고, 소리 내어 읽은 것을 받아 적는다 */
  readings: {
    list: () => req<ReadingSummary[]>("GET", "/api/readings"),
    get: (id: string) => req<Reading>("GET", `/api/readings/${enc(id)}`),
    /** 면들(base64, 읽을 순서대로)을 올려 준비를 시작한다. 바로 "준비 중"인 책이 돌아온다 */
    create: (images: string[]) => req<Reading>("POST", "/api/readings", { images }),
    /** 읽지 못한 면과 만들지 못한 소리만 다시 준비한다 */
    retry: (id: string) => req<Reading>("POST", `/api/readings/${enc(id)}/prepare`),
    /** 그 모드로 끝까지 읽은 결과를 적는다 (일반 읽기는 점수, 따라 읽기는 null) */
    saveResult: (id: string, mode: string, score: number | null) =>
      req<Reading>("PUT", `/api/readings/${enc(id)}/results/${enc(mode)}`, { score }),
    remove: (id: string) => req<{ ok: true }>("DELETE", `/api/readings/${enc(id)}`),
    /** index 번째(0부터) 사진의 주소 */
    imageUrl: (id: string, index = 0) => `/api/readings/${enc(id)}/images/${index}`,
    /** index 번째(0부터) 문장을 읽어 주는 소리의 주소. ko 면 번역을 읽어 주는 소리 */
    audioUrl: (id: string, index: number, ko = false) =>
      `/api/readings/${enc(id)}/audio/${index}${ko ? "?ko=1" : ""}`,
    /** 소리 내어 읽은 녹음(WAV)을 그 책의 언어로 받아 적는다 */
    hear: async (id: string, recording: Blob): Promise<ReadingHeard> => {
      const res = await send(`/api/readings/${enc(id)}/hear`, {
        method: "POST",
        headers: { "Content-Type": recording.type || "audio/wav", Accept: "application/json" },
        body: recording,
      });
      return (await res.json()) as ReadingHeard;
    },
  },
  /** 시간표: 한 주의 표. 가족이 함께 보고 고친다 */
  timetables: {
    list: () => req<Timetable[]>("GET", "/api/timetables"),
    get: (id: string) => req<Timetable>("GET", `/api/timetables/${enc(id)}`),
    /** copyFrom 을 주면 그 시간표의 칸들을 베껴 만든다 */
    create: (b: CreateTimetable) => req<Timetable>("POST", "/api/timetables", b),
    rename: (id: string, title: string) =>
      req<Timetable>("PATCH", `/api/timetables/${enc(id)}`, { title }),
    remove: (id: string) => req<{ ok: true }>("DELETE", `/api/timetables/${enc(id)}`),
    /** 칸들을 넣는다 (한 번에 넣은 칸들은 한 묶음이 된다) */
    addEntries: (id: string, b: AddTimetableEntries) =>
      req<Timetable>("POST", `/api/timetables/${enc(id)}/entries`, b),
    updateEntry: (id: string, entryId: string, b: TimetableEntryInput) =>
      req<Timetable>("PUT", `/api/timetables/${enc(id)}/entries/${enc(entryId)}`, b),
    /** group 이면 함께 넣은 칸들을 모두 지운다 */
    removeEntry: (id: string, entryId: string, group = false) =>
      req<Timetable>(
        "DELETE",
        `/api/timetables/${enc(id)}/entries/${enc(entryId)}${group ? "?group=1" : ""}`,
      ),
    /** 말(글)에서 넣을 칸들을 찾는다. AI 의 답을 기다린다 */
    assist: (text: string) =>
      req<TimetableAssistResult>("POST", "/api/timetables/assist", { text }),
  },
  /** 시간표의 레퍼런스: 안내문의 사진과, 거기서 읽어 낸 프로그램 목록 */
  timetableRefs: {
    list: () => req<TimetableRef[]>("GET", "/api/timetable-refs"),
    get: (id: string) => req<TimetableRef>("GET", `/api/timetable-refs/${enc(id)}`),
    /** 사진들(base64)을 올려 읽기를 시작한다. 바로 "읽는 중"인 레퍼런스가 돌아온다 */
    create: (images: string[]) => req<TimetableRef>("POST", "/api/timetable-refs", { images }),
    patch: (id: string, b: PatchTimetableRef) =>
      req<TimetableRef>("PATCH", `/api/timetable-refs/${enc(id)}`, b),
    /** 사진을 다시 읽어 프로그램 목록을 새로 만든다 */
    reread: (id: string) => req<TimetableRef>("POST", `/api/timetable-refs/${enc(id)}/read`),
    remove: (id: string) => req<{ ok: true }>("DELETE", `/api/timetable-refs/${enc(id)}`),
    imageUrl: (id: string, index = 0) => `/api/timetable-refs/${enc(id)}/images/${index}`,
  },
  /** 학교 시간표: 나이스(NEIS) 교육정보 개방 포털 */
  neis: {
    status: () => req<{ enabled: boolean }>("GET", "/api/neis/status"),
    schools: (q: string) => req<NeisSchool[]>("GET", `/api/neis/schools?q=${enc(q)}`),
    /** 그 교육청(과 구·군)에 등록된 학원과 교습소를 이름으로 찾는다 */
    academies: (p: { office: string; zone: string; q: string }) =>
      req<NeisAcademy[]>("GET", `/api/neis/academies?${new URLSearchParams(p).toString()}`),
    /** date 가 든 주(월~금)의 그 반 시간표 */
    timetable: (p: {
      office: string;
      code: string;
      kind: string;
      grade: string;
      classNm: string;
      date: string;
    }) => req<NeisTimetable>("GET", `/api/neis/timetable?${new URLSearchParams(p).toString()}`),
  },
  /** 채팅: 가족 대화방과 둘의 대화방 */
  chat: {
    rooms: () => req<ChatRoom[]>("GET", "/api/chat/rooms"),
    /** 방의 말 한 묶음 (오래된 것부터). before 를 주면 그 번호보다 앞의 것 */
    messages: (roomId: string, before?: number) =>
      req<ChatMessagePage>(
        "GET",
        `/api/chat/rooms/${enc(roomId)}/messages${before === undefined ? "" : `?before=${before}`}`,
      ),
    /** 말을 보낸다. 만든 말들이 돌아온다 (AI 비서에게 물었으면 "답하는 중"인 답까지) */
    send: (roomId: string, b: SendChat) =>
      req<ChatMessage[]>("POST", `/api/chat/rooms/${enc(roomId)}/messages`, b),
    /** seq 번째 말까지 읽었다고 적는다 */
    read: (roomId: string, seq: number) =>
      req<{ ok: true }>("POST", `/api/chat/rooms/${enc(roomId)}/read`, { seq }),
    remove: (messageId: string) =>
      req<ChatMessage>("DELETE", `/api/chat/messages/${enc(messageId)}`),
    imageUrl: (messageId: string) => `/api/chat/messages/${enc(messageId)}/image`,
    /** 곧 AI 비서에게 물을 것 같다 → 서버가 미리 준비한다 */
    aiWarm: () => req<{ ok: true }>("POST", "/api/chat/ai/warm"),
  },
  admin: {
    updateMember: (id: string, patch: MemberPatch) =>
      req<User>("PATCH", `/api/admin/members/${enc(id)}`, patch),
    setMemberPassword: (id: string, password: string) =>
      req<{ ok: true }>("POST", `/api/admin/members/${enc(id)}/password`, { password }),
    invites: {
      list: () => req<Invite[]>("GET", "/api/admin/invites"),
      create: (b: CreateInvite) => req<CreatedInvite>("POST", "/api/admin/invites", b),
      revoke: (id: string) => req<{ ok: true }>("DELETE", `/api/admin/invites/${enc(id)}`),
    },
    ai: {
      get: () => req<AiSettingsView>("GET", "/api/admin/ai"),
      update: (b: AiSettingsPatch) => req<AiSettingsView>("PATCH", "/api/admin/ai", b),
      test: () => req<AiTestResult>("POST", "/api/admin/ai/test"),
    },
    fish: {
      get: () => req<FishSettingsView>("GET", "/api/admin/fish"),
      update: (b: FishSettingsPatch) => req<FishSettingsView>("PATCH", "/api/admin/fish", b),
      test: () => req<FishTestResult>("POST", "/api/admin/fish/test"),
      /** Fish Audio 에 남은 충전금 (볼 때마다 Fish Audio 에 묻는다. 요금이 들지 않는다) */
      balance: () => req<FishBalance>("GET", "/api/admin/fish/balance"),
    },
    neis: {
      get: () => req<NeisSettingsView>("GET", "/api/admin/neis"),
      update: (b: NeisSettingsPatch) => req<NeisSettingsView>("PATCH", "/api/admin/neis", b),
      test: () => req<NeisTestResult>("POST", "/api/admin/neis/test"),
    },
    molit: {
      get: () => req<MolitSettingsView>("GET", "/api/admin/molit"),
      update: (b: MolitSettingsPatch) => req<MolitSettingsView>("PATCH", "/api/admin/molit", b),
      test: () => req<MolitTestResult>("POST", "/api/admin/molit/test"),
    },
    system: (refresh = false) =>
      req<SystemInfo>("GET", `/api/admin/system${refresh ? "?refresh=1" : ""}`),
  },
};

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "요청에 실패했습니다";
}
