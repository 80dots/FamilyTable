import { Navigate, useNavigate } from "react-router-dom";
import { api } from "@/lib/api";
import { useAuth } from "@/app/auth";
import { AuthForm, AuthLayout } from "@/components/AuthForm";
import { FullScreenSpinner } from "@/components/FullScreenSpinner";

/** 설치 직후 한 번: 첫 관리자 계정을 만든다 */
export function SetupPage() {
  const { status, isLoading, setUser } = useAuth();
  const navigate = useNavigate();
  if (isLoading) return <FullScreenSpinner />;
  if (!status)
    return <FullScreenSpinner label="서버에 연결할 수 없습니다. 잠시 후 다시 시도합니다." />;
  if (!status.setupRequired) return <Navigate to="/" replace />;
  return (
    <AuthLayout
      title="처음 설정"
      description="관리자 계정을 만듭니다. 다른 가족은 설정의 구성원 화면에서 초대 링크로 부릅니다."
    >
      <AuthForm
        create
        submitLabel="관리자 계정 만들기"
        onSubmit={async (c) => {
          setUser(await api.auth.setup(c));
          navigate("/", { replace: true });
        }}
      />
    </AuthLayout>
  );
}
