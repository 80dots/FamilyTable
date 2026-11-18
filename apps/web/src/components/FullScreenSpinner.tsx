import { Loader2 } from "lucide-react";

export function FullScreenSpinner({ label }: { label?: string }) {
  return (
    <div className="text-muted-foreground flex min-h-dvh flex-col items-center justify-center gap-3 p-6 text-center text-sm">
      <Loader2 className="size-6 animate-spin" />
      {label && <p>{label}</p>}
    </div>
  );
}
