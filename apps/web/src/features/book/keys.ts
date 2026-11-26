/**
 * 책 번역의 받아 둔 값(쿼리)의 이름.
 * 책이 바뀌었다는 알림(book.changed)이 오면 ["book"] 아래를 모두 다시 받는다.
 * 글이 놓인 모양(낱말의 자리)과 낱말 설명은 바뀌지 않으므로 그 아래에 두지 않는다 (다시 받지 않게).
 */
export const bookKeys = {
  all: ["book"] as const,
  list: ["book", "list"] as const,
  detail: (id: string) => ["book", "detail", id] as const,
  layout: (id: string, page: number) => ["book-layout", id, page] as const,
  note: (id: string, page: number, target: string) => ["book-note", id, page, target] as const,
};
