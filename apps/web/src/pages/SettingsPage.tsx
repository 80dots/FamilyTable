import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ChevronRight, Loader2, LogOut, Server, Sparkles, Tags, Users } from "lucide-react";
import { PASSWORD_MIN } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { setTheme, useTheme, type Theme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useAuth } from "@/app/auth";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "기기 설정" },
  { value: "light", label: "밝게" },
  { value: "dark", label: "어둡게" },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-muted-foreground text-sm font-medium">{title}</h2>
      {children}
    </section>
  );
}

function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function handle(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (next.length < PASSWORD_MIN) {
      setMessage({ ok: false, text: `새 비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다` });
      return;
    }
    setBusy(true);
    try {
      await api.auth.changePassword({ current, next });
      setCurrent("");
      setNext("");
      setMessage({ ok: true, text: "비밀번호를 바꿨습니다. 다른 기기는 로그아웃됐습니다." });
    } catch (err) {
      setMessage({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handle} className="flex flex-col gap-3 rounded-xl border p-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="current">현재 비밀번호</Label>
        <Input
          id="current"
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          required
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="next">새 비밀번호</Label>
        <Input
          id="next"
          type="password"
          autoComplete="new-password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
          required
        />
      </div>
      {message && (
        <p
          role={message.ok ? "status" : "alert"}
          className={cn("text-sm", message.ok ? "text-muted-foreground" : "text-destructive")}
        >
          {message.text}
        </p>
      )}
      <Button type="submit" variant="outline" className="self-start" disabled={busy || !current || !next}>
        {busy && <Loader2 className="animate-spin" />}
        비밀번호 바꾸기
      </Button>
    </form>
  );
}

export function SettingsPage() {
  const { user, setUser } = useAuth();
  const theme = useTheme();
  const navigate = useNavigate();
  const [loggingOut, setLoggingOut] = useState(false);
  if (!user) return null;

  async function logout() {
    setLoggingOut(true);
    try {
      await api.auth.logout();
    } finally {
      setUser(null);
      navigate("/login", { replace: true });
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-2xl font-semibold">설정</h1>

      <Section title="내 계정">
        <div className="flex items-center gap-3 rounded-xl border p-4">
          <span className="bg-primary text-primary-foreground flex size-10 shrink-0 items-center justify-center rounded-full font-semibold">
            {user.name.slice(0, 1)}
          </span>
          <span className="min-w-0 flex-1 truncate font-medium">{user.name}</span>
          <Badge variant="secondary">{user.role === "admin" ? "관리자" : "구성원"}</Badge>
        </div>
        <PasswordForm />
      </Section>

      <Section title="화면">
        <div role="radiogroup" aria-label="테마" className="bg-muted flex rounded-lg p-1">
          {THEMES.map((t) => (
            <button
              key={t.value}
              type="button"
              role="radio"
              aria-checked={theme === t.value}
              onClick={() => setTheme(t.value)}
              className={cn(
                "flex-1 rounded-md px-3 py-1.5 text-sm font-medium",
                theme === t.value ? "bg-background shadow-sm" : "text-muted-foreground",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
      </Section>

      <Section title="가계부">
        <div className="flex flex-col divide-y rounded-xl border">
          <Link
            to="/settings/ledger-categories"
            className="hover:bg-accent/60 flex items-center gap-3 p-4"
          >
            <Tags className="size-5" />
            <span className="flex-1 font-medium">분류</span>
            <ChevronRight className="text-muted-foreground size-4" />
          </Link>
        </div>
      </Section>

      {user.role === "admin" && (
        <Section title="관리">
          <div className="flex flex-col divide-y rounded-xl border">
            <Link to="/settings/members" className="hover:bg-accent/60 flex items-center gap-3 p-4">
              <Users className="size-5" />
              <span className="flex-1 font-medium">구성원과 초대</span>
              <ChevronRight className="text-muted-foreground size-4" />
            </Link>
            <Link to="/settings/ai" className="hover:bg-accent/60 flex items-center gap-3 p-4">
              <Sparkles className="size-5" />
              <span className="flex-1 font-medium">AI</span>
              <ChevronRight className="text-muted-foreground size-4" />
            </Link>
            <Link to="/settings/system" className="hover:bg-accent/60 flex items-center gap-3 p-4">
              <Server className="size-5" />
              <span className="flex-1 font-medium">시스템 상태</span>
              <ChevronRight className="text-muted-foreground size-4" />
            </Link>
          </div>
        </Section>
      )}

      <Button variant="outline" className="self-start" onClick={logout} disabled={loggingOut}>
        {loggingOut ? <Loader2 className="animate-spin" /> : <LogOut />}
        로그아웃
      </Button>
    </div>
  );
}
