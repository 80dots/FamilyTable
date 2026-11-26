import { useState, type FormEvent, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { PASSWORD_MIN, type Credentials } from "@famtable/shared";
import { errorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Logo } from "@/components/Logo";

/** 로그인·초기 설정·초대 수락 화면의 공통 틀: 가운데 카드 하나 */
export function AuthLayout({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <div className="mb-2 flex items-center gap-2">
            <Logo />
            <span className="text-lg font-semibold">FamilyTable</span>
          </div>
          <CardTitle className="text-xl">{title}</CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </main>
  );
}

interface Props {
  submitLabel: string;
  /** 새 계정을 만드는 폼: 비밀번호 확인 칸과 길이 규칙을 보여 준다 */
  create?: boolean;
  onSubmit: (c: Credentials) => Promise<void>;
}

/** 이름 + 비밀번호 폼 */
export function AuthForm({ submitLabel, create = false, onSubmit }: Props) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handle(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (create && password.length < PASSWORD_MIN) {
      setError(`비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다`);
      return;
    }
    if (create && password !== password2) {
      setError("비밀번호가 서로 다릅니다");
      return;
    }
    setBusy(true);
    try {
      await onSubmit({ name: name.trim(), password });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handle} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="name">이름</Label>
        <Input
          id="name"
          autoComplete="username"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={40}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="password">비밀번호</Label>
        <Input
          id="password"
          type="password"
          autoComplete={create ? "new-password" : "current-password"}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        {create && (
          <p className="text-muted-foreground text-xs">{PASSWORD_MIN}자 이상으로 정하세요.</p>
        )}
      </div>
      {create && (
        <div className="flex flex-col gap-2">
          <Label htmlFor="password2">비밀번호 확인</Label>
          <Input
            id="password2"
            type="password"
            autoComplete="new-password"
            value={password2}
            onChange={(e) => setPassword2(e.target.value)}
            required
          />
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <Button type="submit" size="lg" disabled={busy || !name.trim() || !password}>
        {busy && <Loader2 className="animate-spin" />}
        {submitLabel}
      </Button>
    </form>
  );
}
