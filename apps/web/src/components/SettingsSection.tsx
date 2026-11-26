import type { ReactNode } from "react";

/** 설정 화면의 한 묶음: 흐린 작은 제목과 그 아래의 내용 (설정 · AI · 목소리 화면이 함께 쓴다) */
export function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-muted-foreground text-sm font-medium">{title}</h2>
      {children}
    </section>
  );
}
