// 참여율·인건비 계산 — 정수 연산만 (금액 원, 참여율 bp = 0.01%). 서버·클라이언트 공용 순수 함수.
//
// 계상액   = floor(기준연봉 × 참여율 × 참여 개월수 ÷ 12)   (원 미만 버림, 협약서 계산식)
// 월 인건비 = floor(기준연봉 × 참여율 ÷ 12)                 (참고용 표시)
// 현금·현물 각각 편성액(목표)에 맞춰 "고정하지 않은" 사람들의 참여율을 정한다. 합계가 목표를 넘지 않게 버림.

export const FULL_BP = 10000; // 100%

export type FundType = "CASH" | "IN_KIND";
export const FUND_LABEL: Record<FundType, string> = { CASH: "현금", IN_KIND: "현물" };

export type PlanRow = {
  key: string; // 화면용 식별자
  researcherId: string;
  fundType: FundType;
  startMonth: string; // "YYYY-MM"
  endMonth: string; // "YYYY-MM"
  baseSalary: number; // 기준연봉(원)
  rateBp: number; // 참여율(0.01% 단위)
  locked: boolean; // 참여율 고정(자동 계산에서 제외)
  /** 잔액 넣어주기로 지정한 계상액 = 참여율 계산값 + 넣어준 잔액. 연봉·참여율·기간을 고치거나 자동 계산하면 지워진다 */
  amountOverride?: number | null;
};

const MONTH_RE = /^(\d{4})-(\d{2})$/;

/** "2026-06" ~ "2027-02" → 9 (양 끝 포함). 잘못된 값이면 0 */
export function monthsBetween(start: string, end: string): number {
  const a = MONTH_RE.exec(start);
  const b = MONTH_RE.exec(end);
  if (!a || !b) return 0;
  const n = (Number(b[1]) - Number(a[1])) * 12 + (Number(b[2]) - Number(a[2])) + 1;
  return n > 0 ? n : 0;
}

/** Date → "YYYY-MM" (UTC 기준 — DB 날짜는 자정 UTC 로 저장됨) */
export function toMonth(d: Date | null | undefined): string {
  if (!d) return "";
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function monthlyPay(baseSalary: number, rateBp: number): number {
  if (baseSalary <= 0 || rateBp <= 0) return 0;
  return Number((BigInt(Math.trunc(baseSalary)) * BigInt(Math.trunc(rateBp))) / BigInt(12 * FULL_BP));
}

const DENOM = 12 * FULL_BP; // 120000

/**
 * 계상액 핵심식 — floor(c × bp ÷ 120000), c = 기준연봉 × 참여 개월수.
 * 화면 표시(baseAmount)와 자동 계산(participation-search)이 모두 이 함수를 쓴다.
 * 곱이 2^53 안이면 정수 나머지 연산으로(부동소수점 나눗셈 없이), 넘으면 BigInt 로 계산한다.
 */
export function amountOf(c: number, bp: number): number {
  if (c <= 0 || bp <= 0) return 0;
  const p = c * bp;
  if (Number.isSafeInteger(p)) return (p - (p % DENOM)) / DENOM;
  return Number((BigInt(Math.trunc(c)) * BigInt(Math.trunc(bp))) / BigInt(DENOM));
}

/** 참여율로 계산한 계상액 (끝전 지정 무시) */
export function baseAmount(r: Pick<PlanRow, "baseSalary" | "rateBp" | "startMonth" | "endMonth">): number {
  const m = monthsBetween(r.startMonth, r.endMonth);
  if (r.baseSalary <= 0 || r.rateBp <= 0 || m <= 0) return 0;
  return amountOf(Math.trunc(r.baseSalary) * m, Math.trunc(r.rateBp));
}

/** 이 줄의 계상액 — 잔액 넣어주기로 지정한 값이 있으면 그 값, 없으면 참여율 계산값 */
export function rowAmount(r: Pick<PlanRow, "baseSalary" | "rateBp" | "startMonth" | "endMonth" | "amountOverride">): number {
  return r.amountOverride != null ? r.amountOverride : baseAmount(r);
}

/** 이 줄에 넣어준 잔액 (지정 계상액 − 참여율 계산값). 없으면 0 */
export function extraOf(r: Pick<PlanRow, "baseSalary" | "rateBp" | "startMonth" | "endMonth" | "amountOverride">): number {
  return r.amountOverride != null ? r.amountOverride - baseAmount(r) : 0;
}

/** "YYYY-MM" → 월 번호. 잘못된 값이면 NaN */
function monthIndex(ym: string): number {
  const m = MONTH_RE.exec(ym);
  return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : NaN;
}
function spanOf(r: Pick<PlanRow, "startMonth" | "endMonth">): [number, number] | null {
  const a = monthIndex(r.startMonth);
  const b = monthIndex(r.endMonth);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? [a, b] : null;
}
const overlaps = (x: [number, number], y: [number, number]) => x[0] <= y[1] && y[0] <= x[1];

/**
 * 사람별 월 최대 참여율 — 참여율 100% 제한은 "같은 달에 겹치는 줄"끼리만 적용한다.
 * 예: 현금 11~12월 100% + 현물 1~2월 100% 는 겹치는 달이 없어 최대 100% (문제 없음).
 * 반환: researcherId → { peak: 가장 높은 달의 합(bp), month: 그 달 "YYYY-MM", total: 단순 합(현금+현물 표시용) }
 */
export function peakRateByResearcher(rows: PlanRow[]): Map<string, { peak: number; month: string; total: number }> {
  const out = new Map<string, { peak: number; month: string; total: number }>();
  const byPerson = new Map<string, PlanRow[]>();
  for (const r of rows) {
    if (!r.researcherId) continue;
    byPerson.set(r.researcherId, [...(byPerson.get(r.researcherId) ?? []), r]);
  }
  for (const [id, list] of byPerson) {
    const total = list.reduce((s, r) => s + r.rateBp, 0);
    const spans = list.map((r) => ({ r, sp: spanOf(r) })).filter((x) => x.sp && x.r.rateBp > 0) as { r: PlanRow; sp: [number, number] }[];
    let peak = 0;
    let at = NaN;
    // 합이 바뀌는 곳은 어떤 줄의 시작 달뿐이므로 시작 달들만 보면 된다
    for (const { sp } of spans) {
      const mth = sp[0];
      const sum = spans.reduce((s, x) => s + (x.sp[0] <= mth && mth <= x.sp[1] ? x.r.rateBp : 0), 0);
      if (sum > peak) {
        peak = sum;
        at = mth;
      }
    }
    const month = Number.isFinite(at) ? `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}` : "";
    out.set(id, { peak, month, total });
  }
  return out;
}

/**
 * 자동 계산할 줄의 참여율 상한(bp, 단위 배수로 버림) — 100% − (이 줄 기간과 겹치는 달에 같은 사람의 다른 줄 참여율 합의 최댓값).
 * 같은 사람의 자동 계산 줄이 여러 개 겹치면 남는 몫을 그 수로 나눈다(보수적으로).
 */
export function rateCap(rows: PlanRow[], free: PlanRow[], r: PlanRow, unit: number): number {
  const sp = spanOf(r);
  if (!sp) return 0;
  const fixedSame = rows.filter((x) => x !== r && x.researcherId === r.researcherId && !free.includes(x));
  let used = 0;
  for (let m = sp[0]; m <= sp[1]; m++) {
    const sum = fixedSame.reduce((s, x) => {
      const xs = spanOf(x);
      return s + (xs && xs[0] <= m && m <= xs[1] ? x.rateBp : 0);
    }, 0);
    if (sum > used) used = sum;
  }
  const sharing = free.filter((x) => x.researcherId === r.researcherId && (() => { const xs = spanOf(x); return xs ? overlaps(xs, sp) : false; })()).length || 1;
  const per = Math.floor(Math.max(0, FULL_BP - used) / sharing);
  return per - (per % Math.max(1, unit));
}

export type SolveMode = "uniform" | "fill";

/**
 * fundType 그룹에서 고정하지 않은 행의 참여율을 목표 금액에 맞춘다.
 * - uniform: 모두 같은 참여율 r (단위 unitBp 로 버림). 사람별 상한(100% − 다른 행 참여율)을 넘지 않게 자른다.
 * - fill: uniform 결과에서 남은 금액을 계상액이 큰 사람부터 한 단위씩 더 올려 잔액을 줄인다.
 * 반환: 바뀐 전체 행 목록 (다른 그룹 행은 그대로)
 */
export function solveRates(rows: PlanRow[], fundType: FundType, target: number, unitBp: number, mode: SolveMode): PlanRow[] {
  const unit = Math.max(1, Math.trunc(unitBp));
  const group = rows.filter((r) => r.fundType === fundType);
  const free = group.filter((r) => !r.locked && r.baseSalary > 0 && monthsBetween(r.startMonth, r.endMonth) > 0);
  if (!free.length) return rows;
  const fixed = group.filter((r) => !free.includes(r)).reduce((s, r) => s + rowAmount(r), 0);
  const budget = target - fixed;

  // 사람별 상한: 같은 달에 겹치는 다른 줄 참여율을 뺀 나머지 (겹치지 않는 기간은 서로 상관없음)
  const caps = new Map(free.map((r) => [r.key, rateCap(rows, free, r, unit)]));
  const cap = (r: PlanRow) => caps.get(r.key) ?? 0;

  const sumAt = (bp: number) => free.reduce((s, r) => s + baseAmount({ ...r, rateBp: Math.min(bp, cap(r)) }), 0);

  // 같은 참여율 r 의 최댓값 (단위 배수) — 이분 탐색
  let lo = 0;
  let hi = Math.floor(FULL_BP / unit);
  if (budget <= 0) hi = 0;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (sumAt(mid * unit) <= budget) lo = mid;
    else hi = mid - 1;
  }
  const r0 = lo * unit;
  const next = new Map(free.map((r) => [r.key, Math.min(r0, cap(r))]));

  if (mode === "fill") {
    let total = free.reduce((s, r) => s + baseAmount({ ...r, rateBp: next.get(r.key)! }), 0);
    const order = [...free].sort((a, b) => baseAmount({ ...b, rateBp: FULL_BP }) - baseAmount({ ...a, rateBp: FULL_BP }));
    let changed = true;
    while (changed) {
      changed = false;
      for (const r of order) {
        const cur = next.get(r.key)!;
        if (cur + unit > cap(r)) continue;
        const delta = baseAmount({ ...r, rateBp: cur + unit }) - baseAmount({ ...r, rateBp: cur });
        if (total + delta <= budget) {
          next.set(r.key, cur + unit);
          total += delta;
          changed = true;
        }
      }
    }
  }
  // 자동 계산한 줄은 끝전 지정을 지운다 (참여율이 바뀌었으므로)
  return rows.map((r) => (next.has(r.key) ? { ...r, rateBp: next.get(r.key)!, amountOverride: null } : r));
}

export type RemainderResult =
  | { ok: true; rows: PlanRow[]; key: string; extra: number }
  | { ok: false; reason: string };

/**
 * 잔액 넣어주기 — 그룹의 계상액 합계와 목표의 차이(잔액)를 고른 사람의 계상액에 그대로 더한다.
 * 기준연봉·참여율은 바꾸지 않고 그 줄의 계상액만 "참여율 계산값 + 잔액"으로 지정하며, 그 줄은 🔒 고정한다.
 * 이미 넣어준 잔액이 있으면 다시 계산해 바꾼다(다른 줄이 바뀌어도 다시 누르면 맞춰짐).
 */
export function giveRemainder(rows: PlanRow[], fundType: FundType, target: number, key: string): RemainderResult {
  const who = rows.find((r) => r.key === key && r.fundType === fundType);
  if (!who) return { ok: false, reason: "잔액을 넣어줄 사람을 고르세요." };
  if (who.baseSalary <= 0 || who.rateBp <= 0 || monthsBetween(who.startMonth, who.endMonth) <= 0)
    return { ok: false, reason: "고른 사람의 기준연봉·참여율·참여기간을 먼저 넣으세요." };
  const others = rows.filter((r) => r.fundType === fundType && r !== who).reduce((s, r) => s + rowAmount(r), 0);
  const base = baseAmount(who);
  const extra = target - others - base;
  if (extra < 0) return { ok: false, reason: `계상액 합계가 목표보다 ${(-extra).toLocaleString("ko-KR")}원 많습니다. 참여율을 먼저 낮추세요.` };
  const out = rows.map((r) => (r === who ? { ...r, locked: true, amountOverride: extra > 0 ? base + extra : null } : r));
  return { ok: true, rows: out, key, extra };
}

/** 참여율 표시: 3000 → "30", 3050 → "30.5", 3055 → "30.55" */
export function fmtRate(bp: number): string {
  const s = (bp / 100).toFixed(2);
  return s.replace(/\.?0+$/, "");
}

/** "30.5" → 3050. 소수 둘째 자리까지, 0~100. 잘못된 값이면 null */
export function parseRate(input: string): number | null {
  const s = input.replace(/[%\s]/g, "");
  if (s === "") return 0;
  if (!/^\d{1,3}(\.\d{0,2})?$/.test(s)) return null;
  const [i, f = ""] = s.split(".");
  const bp = Number(i) * 100 + Number((f + "00").slice(0, 2));
  return bp <= FULL_BP ? bp : null;
}
