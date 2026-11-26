import { useState, type FormEvent } from "react";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** 토큰·키 한 칸: 값은 다시 보여 주지 않고, 있는지만 알린다 */
export function SecretField({
  id,
  label,
  saved,
  placeholder,
  busy,
  onSave,
}: {
  id: string;
  label: string;
  saved: boolean;
  placeholder: string;
  busy: boolean;
  /** 빈 글자는 지우기 */
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!value.trim()) return;
    onSave(value);
    setValue("");
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Badge variant={saved ? "success-light" : "outline"}>{saved ? "저장됨" : "없음"}</Badge>
      </div>
      <div className="flex gap-2">
        <Input
          id={id}
          type="password"
          autoComplete="off"
          placeholder={saved ? "새 값으로 바꾸려면 붙여 넣으세요" : placeholder}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button type="submit" disabled={busy || !value.trim()}>
          저장
        </Button>
        {saved && (
          <Button type="button" variant="outline" disabled={busy} onClick={() => onSave("")}>
            지우기
          </Button>
        )}
      </div>
    </form>
  );
}
