import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAuth } from "@/app/auth";
import { AuthForm, AuthLayout } from "@/components/AuthForm";
import { FullScreenSpinner } from "@/components/FullScreenSpinner";
import { Button } from "@/components/ui/button";

const REASONS = {
  notfound: "초대 링크를 찾을 수 없습니다. 주소를 다시 확인하세요.",
  used: "이미 사용한 초대 링크입니다.",
  expired: "기한이 지난 초대 링크입니다. 새 링크를 받으세요.",
  revoked: "취소된 초대 링크입니다.",
};

/** 초대 링크로 들어온 가족이 자기 계정을 만든다 */
export function InvitePage() {
  const { token = "" } = useParams();
  const { setUser } = useAuth();
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ["auth", "invite", token],
    queryFn: () => api.invites.info(token),
    retry: false,
  });

  if (q.isPending) return <FullScreenSpinner />;
  if (q.isError || !q.data.valid) {
    const message = q.data?.reason ? REASONS[q.data.reason] : "초대 링크를 확인하지 못했습니다.";
    return (
      <AuthLayout title="초대 링크를 쓸 수 없습니다" description={message}>
        <Button asChild variant="outline" className="w-full">
          <Link to="/login">로그인 화면으로</Link>
        </Button>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout
      title="가족 계정 만들기"
      description={`${q.data.invitedBy}님이 초대했습니다. 사용할 이름과 비밀번호를 정하세요.`}
    >
      <AuthForm
        create
        submitLabel="계정 만들고 시작하기"
        onSubmit={async (c) => {
          setUser(await api.invites.accept(token, c));
          navigate("/", { replace: true });
        }}
      />
    </AuthLayout>
  );
}
