import type { ComponentProps } from "react";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";

/**
 * 금액을 적는 칸: 숫자만 받고 세 자리마다 쉼표를 찍어 보여 준다. 끝에 '원'이 붙는다.
 * shadcn 의 InputGroup 이다 (ReUI 의 input-group 예제들이 쓰는 것과 같은 구성: 칸 끝에 단위를 붙인다)
 */
export function WonInput({
  value,
  onChange,
  ...props
}: Omit<ComponentProps<typeof InputGroupInput>, "value" | "onChange"> & {
  /** 비어 있으면 null */
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  return (
    <InputGroup>
      <InputGroupInput
        inputMode="numeric"
        autoComplete="off"
        className="text-right tabular-nums"
        value={value === null ? "" : value.toLocaleString("ko-KR")}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "").slice(0, 12);
          onChange(digits ? Number(digits) : null);
        }}
        {...props}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupText>원</InputGroupText>
      </InputGroupAddon>
    </InputGroup>
  );
}
