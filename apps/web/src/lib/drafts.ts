import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

/**
 * 임시 저장: 찍어서 모으던 사진을 올리기 전에 이 기기에 보관해 둔다 (IndexedDB).
 *
 * 사진을 찍다가 다른 메뉴로 가거나 앱이 닫혀도 사진이 남아, 목록에 "임시 저장"으로 보이고 눌러서 이어 할 수 있다.
 *  - 사진이 바뀔 때마다 바로 적는다 (떠나는 순간에 적으려 하면, 앱이 갑자기 닫힐 때 잃는다)
 *  - 서버에는 올리지 않는다: 이 기기에만 있고, 다른 기기에서는 보이지 않는다
 *  - 계정마다 따로다 (같은 기기에서 다른 계정으로 로그인하면 보이지 않는다)
 *  - 채점이나 번역을 시작하면(서버에 올리면) 지운다
 */

export type DraftKind = "grade" | "book" | "reading";

export interface Draft {
  id: string;
  kind: DraftKind;
  userId: string;
  createdAt: string;
  updatedAt: string;
  /** 모은 사진들 (찍은 순서대로) */
  photos: File[];
  /** 문제집 채점의 지문 사진들 */
  passages: File[];
}

const DB_NAME = "famtable-drafts";
const STORE = "drafts";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("임시 저장소를 열지 못했습니다"));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error ?? new Error("임시 저장하지 못했습니다"));
      tx.onabort = () => reject(tx.error ?? new Error("임시 저장하지 못했습니다"));
    });
  } finally {
    db.close();
  }
}

/** 이 계정이 이 기기에 임시 저장해 둔 것들 (최근에 고친 것부터) */
export async function listDrafts(kind: DraftKind, userId: string): Promise<Draft[]> {
  const all = await withStore<Draft[]>(
    "readonly",
    (store) => store.getAll() as IDBRequest<Draft[]>,
  );
  return all
    .filter((d) => d.kind === kind && d.userId === userId)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

export async function putDraft(draft: Draft): Promise<void> {
  await withStore("readwrite", (store) => store.put(draft));
}

export async function deleteDraft(id: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(id));
}

const draftsKey = (kind: DraftKind, userId: string) => ["drafts", kind, userId] as const;

/** 임시 저장해 둔 것들의 목록. 저장소를 쓸 수 없으면(사생활 보호 모드 등) 빈 목록 */
export function useDrafts(kind: DraftKind, userId: string) {
  return useQuery({
    queryKey: draftsKey(kind, userId),
    queryFn: () => listDrafts(kind, userId).catch((): Draft[] => []),
    enabled: userId !== "",
    staleTime: Infinity,
  });
}

/** 지문이 없는 곳(책 번역)에서 쓰는 빈 목록. 늘 같은 것이어야 한다 (그릴 때마다 새로 만들면 그때마다 다시 적는다) */
const NONE: readonly { file: File }[] = [];

/** 주소 창이 https 가 아니면(집 안의 주소로 들어왔을 때) crypto.randomUUID 를 쓸 수 없다 */
function newDraftId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 모으고 있는 사진들을 임시 저장과 맞춘다: 사진이 바뀔 때마다 적고, 모두 비우면(다 올렸거나 다 뺐으면) 지운다.
 *  - active: 지금 모으고 있는 것의 임시 저장 이름 (목록에서 이것은 빼고 보여 준다). 사진이 없으면 null
 *  - adopt(draft): 목록의 임시 저장을 이어서 하기로 했다 → 그 이름으로 계속 적는다 (바로 뒤에 사진들을 그것으로 바꿔 넣는다)
 */
export function useDraftSync(
  kind: DraftKind,
  userId: string,
  photos: readonly { file: File }[],
  passages: readonly { file: File }[] = NONE,
): { active: string | null; adopt(draft: Draft): void; error: string | null } {
  const qc = useQueryClient();
  const [active, setActive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<{ id: string; createdAt: string } | null>(null);

  useEffect(() => {
    if (!userId) return;
    const refresh = () => void qc.invalidateQueries({ queryKey: draftsKey(kind, userId) });
    if (photos.length + passages.length === 0) {
      const gone = current.current;
      if (!gone) return;
      current.current = null;
      setActive(null);
      void deleteDraft(gone.id).then(refresh, refresh);
      return;
    }
    const now = new Date().toISOString();
    if (!current.current) {
      current.current = { id: newDraftId(), createdAt: now };
      setActive(current.current.id);
    }
    void putDraft({
      id: current.current.id,
      kind,
      userId,
      createdAt: current.current.createdAt,
      updatedAt: now,
      photos: photos.map((p) => p.file),
      passages: passages.map((p) => p.file),
    }).then(
      () => {
        setError(null);
        refresh();
      },
      // 저장할 자리가 모자라거나 저장소를 쓸 수 없다: 모으던 것은 그대로 쓸 수 있다
      () => setError("이 기기에 임시 저장하지 못했습니다. 화면을 떠나면 모은 사진이 사라집니다"),
    );
  }, [kind, userId, photos, passages, qc]);

  return {
    active,
    adopt(draft) {
      current.current = { id: draft.id, createdAt: draft.createdAt };
      setActive(draft.id);
    },
    error,
  };
}
