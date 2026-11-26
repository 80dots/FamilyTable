/**
 * 구성원별 사용 횟수 제한: windowMs 동안 max 번까지.
 * 돌려주는 함수는 한 번 쓸 때마다 부른다. 써도 되면 true (그리고 한 번 쓴 것으로 센다), 넘었으면 false.
 * 서버 하나의 메모리에만 둔다 (다시 시작하면 처음부터 센다).
 */
export function rateLimiter(windowMs: number, max: number): (userId: string) => boolean {
  const calls = new Map<string, number[]>();
  return (userId) => {
    const now = Date.now();
    const recent = (calls.get(userId) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      calls.set(userId, recent);
      return false;
    }
    recent.push(now);
    calls.set(userId, recent);
    return true;
  };
}
