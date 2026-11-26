import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { registerSW } from "virtual:pwa-register";
import { AuthProvider } from "@/app/auth";
import { initDisplay } from "@/lib/display";
import { initTheme } from "@/lib/theme";
// 글꼴을 앱에 싣는다: 기기마다 다른 글꼴로 그려지면 같은 크기로 적어도 글자의 크기와 줄바꿈이 달라진다 (index.css 의 font-family)
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import App from "./App";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 30_000 } },
});

initTheme();
initDisplay();

// 두 손가락으로 벌려 확대하지 못하게 한다. 대부분은 index.html 의 viewport 와 index.css 의 touch-action 이 막고,
// 그것을 따르지 않는 iOS Safari 는 확대 몸짓이 시작될 때 여기서 막는다 (다른 브라우저에는 이 이벤트가 없다)
for (const type of ["gesturestart", "gesturechange", "gestureend"])
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });

// 새 버전이 배포되면 조용히 갱신
registerSW({ immediate: true });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
