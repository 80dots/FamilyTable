/**
 * 화면이 저절로 꺼지지 않게 한다 (Screen Wake Lock). 글을 읽어 주는 동안에는 화면을 만지지 않으므로,
 * 그대로 두면 휴대폰이 화면을 끄고 소리도 멈춘다.
 *
 * 켜 달라는 쪽이 하나라도 있으면 잡아 두고, 모두 놓으면 푼다. 화면이 가려지면(다른 앱으로 갔거나 화면을 직접 껐으면)
 * 브라우저가 풀어 버리므로, 다시 보일 때 다시 잡는다. https(와 localhost)에서만 되고, 못 잡아도 읽기는 그대로 한다.
 */

interface Sentinel {
  release(): Promise<void>;
  addEventListener(type: "release", listener: () => void): void;
}

const holders = new Set<string>();
let lock: Sentinel | null = null;
/** 잡는 중인가 (끝나기 전에 또 청하지 않게) */
let asking = false;
let listening = false;

async function sync(): Promise<void> {
  const want = holders.size > 0 && document.visibilityState === "visible";
  if (!want) {
    const held = lock;
    lock = null;
    await held?.release().catch(() => {});
    return;
  }
  if (lock || asking) return;
  const api = (navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<Sentinel> } }).wakeLock;
  if (!api) return;
  asking = true;
  try {
    const got = await api.request("screen");
    // 브라우저가 스스로 풀었다 (화면이 가려졌다) → 다시 보일 때 다시 잡는다
    got.addEventListener("release", () => {
      if (lock === got) lock = null;
    });
    lock = got;
  } catch {
    /* 배터리가 모자라거나 허락되지 않았다: 화면은 평소대로 꺼진다 */
  } finally {
    asking = false;
  }
  // 잡는 사이에 사정이 바뀌었으면 맞춘다
  if (holders.size === 0 || document.visibilityState !== "visible") void sync();
}

/**
 * 화면을 켜 둘지 알린다. who 는 청하는 쪽의 이름 (같은 이름으로 on 과 off 를 짝지어 부른다)
 */
export function keepAwake(who: string, on: boolean): void {
  if (on === holders.has(who)) return;
  if (on) holders.add(who);
  else holders.delete(who);
  if (!listening) {
    listening = true;
    document.addEventListener("visibilitychange", () => void sync());
  }
  void sync();
}
