import { Panel } from "@/components/Panel";
import { lazy, Suspense, type ComponentProps } from "react";
import { Spinner } from "@/components/ui/spinner";
import type { TimetableGrid as Grid } from "./Grid";

export type { GridBlock } from "./Grid";

/**
 * 시간표의 표는 ReUI 의 Event Calendar 를 쓴다. 덩치가 커서 시간표 화면을 열 때에야 받는다
 * (다른 메뉴만 쓰는 사람의 첫 화면이 느려지지 않게).
 */
const Loaded = lazy(() => import("./Grid").then((m) => ({ default: m.TimetableGrid })));

export function TimetableGrid(props: ComponentProps<typeof Grid>) {
  return (
    <Suspense
      fallback={
        <Panel flush className="flex h-40 items-center justify-center">
          <Spinner aria-label="표를 불러오는 중" className="text-muted-foreground size-5" />
        </Panel>
      }
    >
      <Loaded {...props} />
    </Suspense>
  );
}
