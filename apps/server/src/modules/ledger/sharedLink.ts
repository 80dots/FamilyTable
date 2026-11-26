import { LEDGER_IMPORT_FILE_MAX_BYTES } from "@famtable/shared";

/**
 * Excel 에서 가져오기: 공유 링크의 파일을 받는다. 지금은 OneDrive 의 "링크가 있는 모든 사용자" 링크만 받는다
 * (https://1drv.ms/x/…, https://onedrive.live.com/…).
 *
 * 구성원이 준 주소를 서버가 직접 열지는 않는다 (집 안의 다른 기기로 요청을 보내게 만들 수 없게).
 * 주소는 OneDrive 의 공유 API 에 "이 공유의 파일을 달라"고 묻는 데만 쓰고, 파일은 그 API 가 알려 준
 * Microsoft 의 주소에서만 받는다.
 *
 * OneDrive 는 로그인 없이 여는 공유에 이름 없는 토큰(badger)을 쓴다. OneDrive 의 웹 화면이 쓰는 방식이고
 * 공개 문서에는 없다: Microsoft 가 바꾸면 여기서 받지 못하게 된다 (그때는 파일을 내려받아 올리면 된다).
 */

/** 링크에서 받지 못했다. message 는 그대로 사용자에게 보여 준다 */
export class SharedLinkError extends Error {}

const TOKEN_URL = "https://api-badgerp.svc.ms/v1.0/token";
/** OneDrive 웹 화면의 앱 id (이름 없는 토큰을 받을 때 쓴다) */
const ONEDRIVE_APP_ID = "5cbed6ac-a083-4e14-b191-b4ba07653de2";
const SHARES_API = "https://my.microsoftpersonalcontent.com/_api/v2.0/shares";
const LINK_HOSTS = ["1drv.ms", "onedrive.live.com"];
/** 파일을 받는 주소가 있을 수 있는 곳 */
const DOWNLOAD_HOST_SUFFIXES = [
  ".microsoftpersonalcontent.com",
  ".sharepoint.com",
  ".1drv.com",
  ".onedrive.com",
  ".live.com",
  ".svc.ms",
];
const TIMEOUT_MS = 30_000;
const FALLBACK = "파일을 내려받아 '파일 고르기'로 올려 주세요";

/** 테스트에서 실제 OneDrive 대신 쓸 fetch */
let fetchImpl: typeof fetch = (...args) => fetch(...args);
export function setSharedLinkFetchForTests(fn: typeof fetch | null) {
  fetchImpl = fn ?? ((...args) => fetch(...args));
}

async function request(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError")
      throw new SharedLinkError(`OneDrive 가 제때 답하지 않았습니다. ${FALLBACK}`);
    throw new SharedLinkError(`OneDrive 에 연결할 수 없습니다. ${FALLBACK}`);
  }
}

function allowedDownload(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && DOWNLOAD_HOST_SUFFIXES.some((s) => u.hostname.endsWith(s));
  } catch {
    return false;
  }
}

/** 공유 링크의 Excel 파일을 받는다 */
export async function downloadSharedXlsx(link: string): Promise<{ name: string; data: Buffer }> {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new SharedLinkError("링크의 모양이 올바르지 않습니다");
  }
  if (url.protocol !== "https:" || !LINK_HOSTS.includes(url.hostname.toLowerCase()))
    throw new SharedLinkError(
      `지금은 OneDrive 의 공유 링크(https://1drv.ms/…)만 받을 수 있습니다. 다른 곳의 파일은 ${FALLBACK}`,
    );

  const tokenRes = await request(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId: ONEDRIVE_APP_ID }),
  });
  const token = tokenRes.ok ? ((await tokenRes.json().catch(() => null)) as { token?: unknown } | null)?.token : null;
  if (typeof token !== "string" || !token)
    throw new SharedLinkError(`OneDrive 에서 받을 준비를 하지 못했습니다. ${FALLBACK}`);

  // 공유 주소를 OneDrive 가 정한 방식(u! + base64url)으로 적어 그 공유의 파일을 묻는다
  const shareId = "u!" + Buffer.from(url.toString(), "utf8").toString("base64url");
  const itemRes = await request(
    `${SHARES_API}/${shareId}/driveitem?%24select=name,size,file,%40content.downloadUrl`,
    { headers: { Authorization: `Badger ${token}`, Prefer: "autoredeem" } },
  );
  if (itemRes.status === 401 || itemRes.status === 403)
    throw new SharedLinkError(
      `이 링크는 로그인해야 열립니다. OneDrive 에서 "링크가 있는 모든 사용자"로 공유하거나, ${FALLBACK}`,
    );
  if (itemRes.status === 404) throw new SharedLinkError("링크의 파일을 찾지 못했습니다. 링크를 확인하세요");
  if (!itemRes.ok) throw new SharedLinkError(`OneDrive 가 파일을 내주지 않았습니다 (${itemRes.status}). ${FALLBACK}`);
  const item = (await itemRes.json().catch(() => null)) as Record<string, unknown> | null;
  const name = typeof item?.name === "string" ? item.name : "";
  const size = typeof item?.size === "number" ? item.size : 0;
  const downloadUrl = item?.["@content.downloadUrl"];
  if (typeof downloadUrl !== "string" || !allowedDownload(downloadUrl))
    throw new SharedLinkError(`링크가 파일이 아니거나 받을 수 없는 파일입니다. ${FALLBACK}`);
  if (name && !/\.xlsx$/i.test(name))
    throw new SharedLinkError("Excel 파일(.xlsx)의 링크가 아닙니다");
  if (size > LEDGER_IMPORT_FILE_MAX_BYTES) throw new SharedLinkError("파일이 너무 큽니다 (10MB 까지)");

  const fileRes = await request(downloadUrl);
  // 다른 곳으로 넘겨졌다면 그곳도 Microsoft 의 주소여야 한다
  if (!fileRes.ok || (fileRes.url && !allowedDownload(fileRes.url)))
    throw new SharedLinkError(`파일을 받지 못했습니다. ${FALLBACK}`);
  const data = Buffer.from(await fileRes.arrayBuffer());
  if (data.length > LEDGER_IMPORT_FILE_MAX_BYTES) throw new SharedLinkError("파일이 너무 큽니다 (10MB 까지)");
  return { name, data };
}
