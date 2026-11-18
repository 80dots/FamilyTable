import { cn } from "@/lib/utils";

/** 앱 아이콘과 같은 그림: 녹색 바탕에 흰 식탁 (packaging/spk/gen-icons.mjs 와 좌표가 같다) */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 128 128" className={cn("size-8 shrink-0", className)} aria-hidden="true">
      <rect width="128" height="128" rx="29" fill="#16794f" />
      <rect x="26" y="44" width="76" height="14" rx="7" fill="#fff" />
      <rect x="36" y="54" width="12" height="36" rx="6" fill="#fff" />
      <rect x="80" y="54" width="12" height="36" rx="6" fill="#fff" />
    </svg>
  );
}
