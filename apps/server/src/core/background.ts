/**
 * 뒤에서 도는 일들을 모아 둔다: 처리기는 일을 맡기고 바로 답하고, 시험은 idle() 로 그 일들이 끝나기를 기다린다.
 * 모듈마다 같은 코드를 두던 것을 하나로 모았다 (책 번역 · 채팅 · 책읽기 · 학습 · 시간표)
 */
export function backgroundTasks() {
  const running = new Set<Promise<void>>();
  return {
    /** 일을 맡긴다 (끝나면 목록에서 빠진다) */
    run(task: Promise<void>): void {
      running.add(task);
      void task.finally(() => running.delete(task));
    },
    /** 맡긴 일이 모두 끝날 때까지 기다린다 (기다리는 동안 새로 맡긴 일까지) */
    async idle(): Promise<void> {
      while (running.size > 0) await Promise.all([...running]);
    },
  };
}
