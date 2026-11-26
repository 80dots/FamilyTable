import { PageHeader } from "@/components/PageHeader";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ErrorState, ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Loader2 } from "lucide-react";
import {
  PASSWORD_MIN,
  type CreatedInvite,
  type Invite,
  type MemberPatch,
  type Role,
  type User,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/app/auth";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const ROLE_LABEL: Record<Role, string> = { admin: "관리자", member: "구성원" };
const EXPIRY_OPTIONS = [
  { hours: 24, label: "1일" },
  { hours: 48, label: "2일" },
  { hours: 24 * 7, label: "7일" },
];

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" });
}

function MemberRow({ member, isSelf }: { member: User; isSelf: boolean }) {
  const qc = useQueryClient();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const patch = useMutation({
    mutationFn: (p: MemberPatch) => api.admin.updateMember(member.id, p),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["members"] }),
  });
  const reset = useMutation({
    mutationFn: () => api.admin.setMemberPassword(member.id, password),
    onSuccess: () => {
      setPassword("");
      setPasswordOpen(false);
      setNotice("새 비밀번호를 정했습니다. 이 구성원의 모든 기기가 로그아웃됐습니다.");
    },
  });
  const error = patch.error ?? reset.error;

  function submitPassword(e: FormEvent) {
    e.preventDefault();
    setNotice(null);
    reset.mutate();
  }

  return (
    <li className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{member.name}</span>
        {isSelf && <span className="text-muted-foreground text-sm">(나)</span>}
        <Badge variant={member.role === "admin" ? "primary-light" : "outline"}>
          {ROLE_LABEL[member.role]}
        </Badge>
        {member.status === "disabled" && <Badge variant="outline">비활성</Badge>}
      </div>
      <p className="text-muted-foreground text-sm">
        {member.lastSeenAt ? `마지막 접속 ${formatDate(member.lastSeenAt)}` : "아직 접속한 적 없음"}
      </p>
      {!isSelf && (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={patch.isPending}
            onClick={() => patch.mutate({ role: member.role === "admin" ? "member" : "admin" })}
          >
            {member.role === "admin" ? "구성원으로 바꾸기" : "관리자로 바꾸기"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={patch.isPending}
            onClick={() =>
              patch.mutate({ status: member.status === "active" ? "disabled" : "active" })
            }
          >
            {member.status === "active" ? "비활성화" : "다시 활성화"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setPasswordOpen((v) => !v)}>
            비밀번호 다시 정하기
          </Button>
        </div>
      )}
      {passwordOpen && (
        <form onSubmit={submitPassword} className="flex flex-wrap items-center gap-2">
          <Input
            type="password"
            autoComplete="new-password"
            aria-label={`${member.name}의 새 비밀번호`}
            placeholder={`새 비밀번호 (${PASSWORD_MIN}자 이상)`}
            className="max-w-64"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            disabled={reset.isPending || password.length < PASSWORD_MIN}
          >
            {reset.isPending && <Loader2 className="animate-spin" />}
            저장
          </Button>
        </form>
      )}
      {notice && (
        <p role="status" className="text-muted-foreground text-sm">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(error)}
        </p>
      )}
    </li>
  );
}

function InviteSection() {
  const qc = useQueryClient();
  const [role, setRole] = useState<Role>("member");
  const [hours, setHours] = useState(48);
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [copied, setCopied] = useState(false);
  const list = useQuery({ queryKey: ["invites"], queryFn: api.admin.invites.list });
  const refresh = () => qc.invalidateQueries({ queryKey: ["invites"] });
  const create = useMutation({
    mutationFn: () => api.admin.invites.create({ role, expiresInHours: hours }),
    onSuccess: (inv) => {
      setCreated(inv);
      setCopied(false);
      void refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.admin.invites.revoke(id),
    onSuccess: (_data, id) => {
      if (created?.id === id) setCreated(null);
      void refresh();
    },
  });
  const link = created ? `${location.origin}/invite/${created.token}` : "";
  const active = (list.data ?? []).filter((i: Invite) => i.state === "active");

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      /* 복사 권한이 없으면 주소 칸에서 직접 복사한다 */
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-muted-foreground text-sm font-medium">초대</h2>
      <Panel className="flex flex-col gap-3">
        <p className="text-sm">
          초대 링크를 만들어 가족에게 보내면, 받은 사람이 직접 이름과 비밀번호를 정합니다.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect
            aria-label="역할"
            value={role}
            onChange={(e) => setRole(e.target.value as Role)}
          >
            <NativeSelectOption value="member">구성원</NativeSelectOption>
            <NativeSelectOption value="admin">관리자</NativeSelectOption>
          </NativeSelect>
          <NativeSelect
            aria-label="링크 유효 기간"
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
          >
            {EXPIRY_OPTIONS.map((o) => (
              <NativeSelectOption key={o.hours} value={o.hours}>
                {o.label} 동안 유효
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button onClick={() => create.mutate()} disabled={create.isPending}>
            {create.isPending && <Loader2 className="animate-spin" />}
            초대 링크 만들기
          </Button>
        </div>
        {create.error && (
          <p role="alert" className="text-destructive text-sm">
            {errorMessage(create.error)}
          </p>
        )}
        {created && (
          <div className="bg-muted flex flex-col gap-2 rounded-lg p-3">
            <p className="text-sm font-medium">
              이 링크는 지금만 볼 수 있습니다. 복사해서 보내세요.
            </p>
            <div className="flex gap-2">
              <Input
                readOnly
                value={link}
                aria-label="초대 링크"
                onFocus={(e) => e.target.select()}
              />
              <Button variant="outline" onClick={copy}>
                {copied ? <Check /> : <Copy />}
                {copied ? "복사됨" : "복사"}
              </Button>
            </div>
          </div>
        )}
      </Panel>
      {active.length > 0 && (
        <Panel as="ul" flush className="flex flex-col divide-y">
          {active.map((inv) => (
            <li key={inv.id} className="flex flex-wrap items-center gap-2 p-4">
              <span className="min-w-0 flex-1 text-sm">
                {ROLE_LABEL[inv.role]} 초대 · 만료 {formatDate(inv.expiresAt)}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={revoke.isPending}
                onClick={() => revoke.mutate(inv.id)}
              >
                취소
              </Button>
            </li>
          ))}
        </Panel>
      )}
    </section>
  );
}

export function MembersPage() {
  const { user } = useAuth();
  const members = useQuery({ queryKey: ["members"], queryFn: api.members.list });
  return (
    <div className="flex flex-col gap-8">
      <PageHeader back={{ to: "/settings", label: "설정" }} title="구성원과 초대" />

      <section className="flex flex-col gap-3">
        <h2 className="text-muted-foreground text-sm font-medium">구성원</h2>
        {members.isPending ? (
          <ListSkeleton />
        ) : members.isError ? (
          <ErrorState
            message={errorMessage(members.error)}
            onRetry={() => void members.refetch()}
          />
        ) : (
          <Panel as="ul" flush className="flex flex-col divide-y">
            {members.data.map((m) => (
              <MemberRow key={m.id} member={m} isSelf={m.id === user?.id} />
            ))}
          </Panel>
        )}
      </section>

      <InviteSection />
    </div>
  );
}
