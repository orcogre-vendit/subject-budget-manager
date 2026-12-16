// 거래 상태 — 신청(품의) → 등록(RCMS 사용등록) → 완료(이체 실행). 취소는 집계에서 빠진다.
export const TX_STATUSES = ["신청", "등록", "완료", "취소"] as const;
export type TxStatus = (typeof TX_STATUSES)[number];

export function isTxStatus(s: unknown): s is TxStatus {
  return typeof s === "string" && (TX_STATUSES as readonly string[]).includes(s);
}

const RANK: Record<string, number> = { 신청: 0, 등록: 1, 완료: 2 };

/** 상태를 앞으로만 올린다(신청→등록→완료). 취소·이미 더 진행된 상태는 그대로. target 이 null 이면 그대로 */
export function advanceStatus(current: string, target: "등록" | "완료" | null): string {
  if (!target || current === "취소") return current;
  return (RANK[current] ?? 0) >= RANK[target] ? current : target;
}

/** 상태 배지 색 */
export function statusBadgeClass(s: string): string {
  if (s === "완료") return "bg-green-100 text-green-700";
  if (s === "등록") return "bg-blue-100 text-blue-700";
  if (s === "취소") return "bg-slate-200 text-slate-500";
  return "bg-amber-100 text-amber-700";
}
