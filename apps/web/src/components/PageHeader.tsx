import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronLeft } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * 화면의 머리: 돌아가는 링크(있으면), 제목과 한 줄 설명은 왼쪽에, 단추들은 오른쪽에.
 * 모든 화면이 같은 크기와 간격의 제목을 쓰게 한다.
 * 제목은 자료를 받은 뒤에야 아는 화면이 있다: 그동안에는 돌아가는 링크만 보인다.
 */
export function PageHeader({
  back,
  title,
  description,
  actions,
  className,
}: {
  /** 위 층의 화면으로 돌아가는 링크 */
  back?: { to: string; label: string };
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex flex-col gap-2", className)}>
      {back && (
        <Link
          to={back.to}
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 self-start text-sm transition-colors"
        >
          <ChevronLeft className="size-4" />
          {back.label}
        </Link>
      )}
      {(title || actions) && (
        <div className="flex items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            {title && <h1 className="text-xl font-semibold tracking-tight break-words">{title}</h1>}
            {description && <p className="text-muted-foreground text-sm">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
        </div>
      )}
    </header>
  );
}
