"use client";

// 협약변경 기관 신청 상태 — 작성 중 → 신청함 → 반려(수정 후 재신청) / 승인
import { useState } from "react";
import { useRouter } from "next/navigation";
import { SUBMIT_STATUSES, submitInfo } from "@/lib/amendment";
import type { ActResult } from "@/app/projects/[id]/years/[yearId]/amendments/actions";

export default function AmendmentSubmitStatus({
  amendmentId,
  value,
  applied,
  setStatus,
}: {
  amendmentId: string;
  value: string | null;
  applied: boolean;
  setStatus: (id: string, value: string) => Promise<ActResult>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const cur = submitInfo(value);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm print:hidden">
      <span className="font-medium text-slate-600">기관 신청 상태</span>
      <span className={`rounded px-2 py-0.5 text-xs font-semibold ${cur.cls}`}>{cur.label}</span>
      <span className="text-slate-300">|</span>
      {SUBMIT_STATUSES.filter((s) => s.value !== (value ?? "")).map((s) => (
        <button
          key={s.value}
          type="button"
          disabled={busy || (s.value === "APPROVED" && !applied)}
          title={s.value === "APPROVED" && !applied ? "먼저 장부에 반영하세요" : undefined}
          onClick={async () => {
            if (s.value === "APPROVED" && !window.confirm("승인으로 바꾸면 이 협약변경은 더 수정할 수 없고, 다음 협약변경을 새로 만들 수 있게 됩니다. 진행할까요?")) return;
            setBusy(true);
            const r = await setStatus(amendmentId, s.value);
            setBusy(false);
            setMsg(r.ok ? { ok: true, text: r.text ?? "완료" } : { ok: false, text: r.error });
            if (r.ok) router.refresh();
          }}
          className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
        >
          → {s.label}
        </button>
      ))}
      <span className="w-full text-xs text-slate-500">
        {value === "REJECTED"
          ? "반려됐으면 새로 만들지 말고 이 건을 수정해 다시 신청하세요. 대비표의 변경 전은 원래 협약 그대로 유지됩니다."
          : value === "APPROVED"
            ? "승인 완료 — 다음 협약변경은 새로 만듭니다."
            : "승인 전에는 새 협약변경을 만들지 않고 이 건을 고칩니다 (두 건이 동시에 걸리면 결국 합쳐야 하므로)."}
      </span>
      {msg && <span className={`w-full text-xs ${msg.ok ? "text-green-700" : "text-red-600"}`}>{msg.text}</span>}
    </div>
  );
}
