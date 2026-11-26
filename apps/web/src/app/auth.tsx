import { createContext, useContext, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import type { AuthStatus, User } from "@famtable/shared";
import { api } from "@/lib/api";
import { FullScreenSpinner } from "@/components/FullScreenSpinner";

interface AuthContextValue {
  status: AuthStatus | undefined;
  user: User | null;
  isLoading: boolean;
  /** 로그인·로그아웃 직후 호출한다. 다른 계정의 데이터가 화면에 남지 않게 캐시를 비운다 */
  setUser: (user: User | null) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const STATUS_KEY = ["auth", "status"];

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: STATUS_KEY, queryFn: api.auth.status, staleTime: 60_000 });
  const value: AuthContextValue = {
    status: q.data,
    user: q.data?.user ?? null,
    isLoading: q.isPending,
    setUser: (user) => {
      // 가계부는 계정마다 보이는 것이 다르다 → 계정이 바뀌면 받아 둔 것을 모두 버린다
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
      qc.setQueryData<AuthStatus>(STATUS_KEY, { setupRequired: false, user });
    },
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("AuthProvider 바깥에서 useAuth 를 호출했습니다");
  return ctx;
}

/** 로그인한 사람이 관리자인가 (관리자에게만 보이는 메뉴 · 단추가 쓴다) */
export function useIsAdmin(): boolean {
  return useAuth().user?.role === "admin";
}

/** 로그아웃: 서버에 알리고(실패해도) 로그인 화면으로 보낸다. 설정 화면과 왼쪽 메뉴의 계정 메뉴가 쓴다 */
export function useLogout(): { logout: () => Promise<void>; pending: boolean } {
  const { setUser } = useAuth();
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  async function logout() {
    setPending(true);
    try {
      await api.auth.logout();
    } finally {
      setUser(null);
      navigate("/login", { replace: true });
    }
  }
  return { logout, pending };
}

/** 로그인 필수 영역. 초기 설정 전이면 /setup, 비로그인은 /login 으로 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status, isLoading } = useAuth();
  const location = useLocation();
  if (isLoading) return <FullScreenSpinner />;
  if (!status)
    return <FullScreenSpinner label="서버에 연결할 수 없습니다. 잠시 후 다시 시도합니다." />;
  if (status.setupRequired) return <Navigate to="/setup" replace />;
  if (!status.user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <>{children}</>;
}

/** 관리자만 들어오는 화면 */
export function RequireAdmin({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (user?.role !== "admin") return <Navigate to="/settings" replace />;
  return <>{children}</>;
}

/** 로그인한 사용자는 들어올 필요 없는 영역 (로그인 화면) */
export function RedirectIfAuthed({ children }: { children: ReactNode }) {
  const { status, isLoading } = useAuth();
  if (isLoading) return <FullScreenSpinner />;
  if (status?.setupRequired) return <Navigate to="/setup" replace />;
  if (status?.user) return <Navigate to="/" replace />;
  return <>{children}</>;
}
