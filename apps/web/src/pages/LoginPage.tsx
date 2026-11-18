import { useLocation, useNavigate } from "react-router-dom";
import { api } from "@/lib/api";
import { useAuth } from "@/app/auth";
import { AuthForm, AuthLayout } from "@/components/AuthForm";

export function LoginPage() {
  const { setUser } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? "/";
  return (
    <AuthLayout title="로그인">
      <AuthForm
        submitLabel="로그인"
        onSubmit={async (c) => {
          setUser(await api.auth.login(c));
          navigate(from, { replace: true });
        }}
      />
    </AuthLayout>
  );
}
