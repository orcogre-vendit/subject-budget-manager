// 참여율 자동 계산 "잔액 최소" — (잔액, 참여율 편차) 두 목적의 파레토 프론트를 구한다. 정수 연산만.
//
// 변수: 고정하지 않은 줄의 참여율 k_i (단위 u 의 정수배, bp = 0.01%)
// 계상액: A_i = floor(S_i × M_i × k_i ÷ 120000)  — participation.amountOf (화면 표시와 같은 함수)
// 제약: ΣA_i ≤ 남은 목표 T' (고정 줄 계상액을 뺀 값), 사람별 참여율 합(현금+현물) ≤ 100%
// 목적: 잔액 T' − ΣA_i 최소, 편차 max k − min k 최소. 같은 편차 안에서는 균등값과의 차 제곱합 → 기존 값에서 덜 바뀐 해 순.
//
// 탐색: 균등 참여율 k0 = floor(T' × 120000 ÷ Σc) 를 기준으로, n−1명은 k0 ± W 단계를 전수 탐색하고
// 마지막 1명(단위 금액이 가장 작은 사람)은 남은 금액으로 직접 구한다(버림). W = 10 → 20 → 40, 잔액 0 을 찾으면 멈춘다.
// 조합이 너무 많으면(사람이 많으면) 단위 금액이 큰 사람부터 균등값에 묶어 두고 나머지만 탐색한다. 시간 상한 약 180ms.
import { FULL_BP, amountOf, monthsBetween, type FundType, type PlanRow } from "@/lib/participation";

const DENOM = 12 * FULL_BP;
const W_STEPS = [10, 20, 40];
const COMBO_LIMIT = 1_200_000;
const TIME_LIMIT_MS = 180;

export type Candidate = {
  /** 줄 key → 참여율(bp) — 고정하지 않은 줄만 */
  rates: Record<string, number>;
  /** 남은 목표 대비 잔액(원) */
  residual: number;
  /** 참여율 편차 max − min (bp) */
  spread: number;
  /** 균등값과의 차 제곱합 (비교용 정수: n·Σk² − (Σk)²) */
  sumSq: number;
  /** 기존 값에서 바뀐 정도 Σ|k − 기존| (bp) */
  moved: number;
  /** 대표 해 표시: 잔액 최소 / 편차 최소 / 무릎점 */
  tags: ("min-residual" | "min-spread" | "knee")[];
};

export type ParetoResult =
  | {
      ok: true;
      /** 고정 줄 계상액을 뺀 남은 목표 */
      budget: number;
      /** 프론트 전체 (편차 오름차순 = 잔액 내림차순) */
      front: Candidate[];
      /** 보여 줄 대표 해 3~5개 (잔액 오름차순, 첫 번째가 기본 선택 = 잔액 최소) */
      picks: Candidate[];
      minResidual: number;
      /** 마지막으로 탐색한 폭 W (단위 단계 수) */
      width: number;
      /** 탐색에서 균등값에 묶어 둔 줄 수 (사람이 많을 때) */
      pinned: number;
      /** 시간 상한에 걸려 더 넓게 못 찾았는지 */
      timedOut: boolean;
    }
  | { ok: false; reason: string };

type Var = { key: string; c: number; capSteps: number; cur: number };

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/** 고정하지 않은 줄과 사람별 참여율 상한(단위 배수). solveRates 와 같은 규칙 */
function freeVars(rows: PlanRow[], fundType: FundType, unit: number) {
  const group = rows.filter((r) => r.fundType === fundType);
  const free = group.filter((r) => !r.locked && r.baseSalary > 0 && monthsBetween(r.startMonth, r.endMonth) > 0);
  const fixedRows = group.filter((r) => !free.includes(r));
  const others = new Map<string, number>();
  for (const r of rows) if (!free.includes(r)) others.set(r.researcherId, (others.get(r.researcherId) ?? 0) + r.rateBp);
  const freeCount = new Map<string, number>();
  for (const r of free) freeCount.set(r.researcherId, (freeCount.get(r.researcherId) ?? 0) + 1);
  const vars: Var[] = free.map((r) => {
    const left = Math.max(0, FULL_BP - (others.get(r.researcherId) ?? 0));
    const per = Math.floor(left / (freeCount.get(r.researcherId) ?? 1));
    return { key: r.key, c: Math.trunc(r.baseSalary) * monthsBetween(r.startMonth, r.endMonth), capSteps: Math.floor(per / unit), cur: r.rateBp };
  });
  return { vars, fixedRows };
}

/** A(k) ≤ rem 인 가장 큰 bp: floor(c·k/120000) ≤ rem ⇔ c·k ≤ (rem+1)·120000 − 1 */
function maxBpWithin(c: number, rem: number): number {
  if (rem < 0) return -1;
  const top = (rem + 1) * DENOM - 1;
  if (Number.isSafeInteger(top)) return (top - (top % c)) / c;
  return Number(BigInt(top) / BigInt(c));
}

export function paretoRates(rows: PlanRow[], fundType: FundType, target: number, unitBp: number, fixedAmount: (r: PlanRow) => number): ParetoResult {
  const unit = Math.max(1, Math.trunc(unitBp));
  const { vars, fixedRows } = freeVars(rows, fundType, unit);
  if (!vars.length) return { ok: false, reason: "자동 계산할 줄이 없습니다 (모두 🔒 고정이거나 기준연봉·참여기간이 비어 있음)." };
  const fixed = fixedRows.reduce((s, r) => s + fixedAmount(r), 0);
  const budget = target - fixed;
  if (budget < 0) return { ok: false, reason: `🔒 고정한 줄의 계상액(${fixed.toLocaleString("ko-KR")}원)이 이미 목표보다 많습니다.` };

  const sumC = vars.reduce((s, v) => s + v.c, 0);
  const k0 = maxBpWithin(sumC, budget); // floor(T'·120000 / Σc) 와 같은 값(버림)
  const s0 = Math.floor(Math.min(k0, FULL_BP) / unit);

  // 마지막 사람 = 단위 금액이 가장 작은 사람(잔액을 가장 잘게 메운다). 나머지는 탐색 대상
  const order = [...vars].sort((a, b) => b.c - a.c); // 큰 것부터
  const last = order[order.length - 1];
  const rest = order.slice(0, -1);
  const n = vars.length;

  const best = new Map<number, { rates: Record<string, number>; residual: number; sumSq: number; moved: number }>();
  const started = now();
  let timedOut = false;
  let width = 0;
  let pinned = 0;
  let iter = 0;

  for (const W of W_STEPS) {
    width = W;
    const lo = Math.max(0, s0 - W);
    const range = (v: Var) => Math.max(1, Math.min(v.capSteps, s0 + W) - lo + 1);
    // 조합 수가 너무 많으면 단위 금액이 큰 사람부터 균등값에 묶는다
    const search = [...rest];
    const pins: Var[] = [];
    while (search.length > 1 && search.reduce((p, v) => p * range(v), 1) > COMBO_LIMIT) pins.push(search.shift()!);
    pinned = pins.length;
    const all = [...search, ...pins];
    const steps = new Array<number>(all.length).fill(0);
    let pinnedSum = 0;
    pins.forEach((v, i) => {
      steps[search.length + i] = Math.min(s0, v.capSteps);
      pinnedSum += amountOf(v.c, steps[search.length + i] * unit);
    });
    if (pinnedSum > budget) break;

    // 깊이별 누적값(최소·최대 단계, Σk, Σk², 바뀐 정도)을 미리 잡은 배열에 둔다 — 잎에서 O(1) 평가, 할당 없음
    const D = search.length + 1;
    const MN = new Float64Array(D).fill(Infinity);
    const MX = new Float64Array(D).fill(-Infinity);
    const SK = new Float64Array(D);
    const SK2 = new Float64Array(D);
    const MV = new Float64Array(D);
    pins.forEach((v, i) => {
      const st = steps[search.length + i];
      const k = st * unit;
      MN[0] = Math.min(MN[0], st);
      MX[0] = Math.max(MX[0], st);
      SK[0] += k;
      SK2[0] += k * k;
      MV[0] += Math.abs(k - v.cur);
    });
    // 사람별 계상액 표 (단계 lo..hi)
    const hiOf = search.map((v) => Math.min(v.capSteps, s0 + W));
    const amt = search.map((v, i) => {
      const t: number[] = [];
      for (let st = lo; st <= hiOf[i]; st++) t.push(amountOf(v.c, st * unit));
      return t;
    });

    const consider = (d: number, lastSteps: number, residual: number) => {
      const mx = MX[d] > lastSteps ? MX[d] : lastSteps;
      const mn = MN[d] < lastSteps ? MN[d] : lastSteps;
      const spread = (mx - mn) * unit;
      const b = best.get(spread);
      if (b && residual > b.residual) return;
      const k = lastSteps * unit;
      const sk = SK[d] + k;
      const sumSq = n * (SK2[d] + k * k) - sk * sk;
      const moved = MV[d] + Math.abs(k - last.cur);
      if (b && residual === b.residual && (sumSq > b.sumSq || (sumSq === b.sumSq && moved >= b.moved))) return;
      const rates: Record<string, number> = { [last.key]: k };
      for (let i = 0; i < all.length; i++) rates[all[i].key] = steps[i] * unit;
      best.set(spread, { rates, residual, sumSq, moved });
    };

    const dfs = (i: number, partial: number): void => {
      if (timedOut) return;
      if (i === search.length) {
        const rem = budget - partial;
        const kmax = maxBpWithin(last.c, rem);
        if (kmax < 0) return;
        const ls = Math.min(last.capSteps, Math.floor(Math.min(kmax, FULL_BP) / unit));
        if (ls < 0) return;
        consider(i, ls, rem - amountOf(last.c, ls * unit));
        // 마지막 사람이 다른 사람들보다 높으면, 잔액을 조금 남기더라도 편차를 줄이는 해도 후보로
        const mx = MX[i];
        if (mx >= 0 && ls > mx) consider(i, mx, rem - amountOf(last.c, mx * unit));
        if ((++iter & 0x3fff) === 0 && now() - started > TIME_LIMIT_MS) timedOut = true;
        return;
      }
      const v = search[i];
      const t = amt[i];
      for (let st = lo; st <= hiOf[i]; st++) {
        const a = t[st - lo];
        if (partial + a > budget) break; // 참여율이 오르면 계상액도 오르므로 더 볼 필요 없음
        steps[i] = st;
        const k = st * unit;
        MN[i + 1] = st < MN[i] ? st : MN[i];
        MX[i + 1] = st > MX[i] ? st : MX[i];
        SK[i + 1] = SK[i] + k;
        SK2[i + 1] = SK2[i] + k * k;
        MV[i + 1] = MV[i] + Math.abs(k - v.cur);
        dfs(i + 1, partial + a);
      }
    };
    dfs(0, pinnedSum);

    let minRes = Infinity;
    for (const b of best.values()) if (b.residual < minRes) minRes = b.residual;
    if (minRes === 0 || timedOut) break;
  }

  if (!best.size) return { ok: false, reason: "목표를 넘지 않는 참여율 조합을 찾지 못했습니다." };

  // 파레토 프론트: 편차 오름차순으로 훑으며 잔액이 더 작아지는 해만 남긴다 (지배당하는 해 제거)
  const sorted = [...best.entries()].sort((a, b) => a[0] - b[0]);
  const front: Candidate[] = [];
  let bestRes = Infinity;
  for (const [spread, b] of sorted) {
    if (b.residual >= bestRes) continue;
    bestRes = b.residual;
    front.push({ rates: b.rates, residual: b.residual, spread, sumSq: b.sumSq, moved: b.moved, tags: [] });
  }

  const picks = pickRepresentatives(front);
  return { ok: true, budget, front, picks, minResidual: front[front.length - 1].residual, width, pinned, timedOut };
}

/** 대표 해 3~5개 — 잔액 최소, 편차 최소, 무릎점, 그 사이 고르게. 잔액 오름차순으로 (첫 번째 = 잔액 최소) */
export function pickRepresentatives(front: Candidate[]): Candidate[] {
  if (!front.length) return [];
  const iMinSpread = 0;
  const iMinRes = front.length - 1;
  // 무릎점: 양 끝을 이은 직선에서 가장 먼(아래로 볼록한) 점 — 정규화한 (편차, 잔액) 에서 1 − r̂ − ŝ 최대. 양 끝 제외
  const s0 = front[iMinSpread].spread;
  const s1 = front[iMinRes].spread;
  const r0 = front[iMinRes].residual;
  const r1 = front[iMinSpread].residual;
  let iKnee = -1;
  let bestScore = -Infinity;
  for (let i = 1; i < front.length - 1; i++) {
    const sn = s1 > s0 ? (front[i].spread - s0) / (s1 - s0) : 0;
    const rn = r1 > r0 ? (front[i].residual - r0) / (r1 - r0) : 0;
    const score = 1 - rn - sn;
    if (score > bestScore) {
      bestScore = score;
      iKnee = i;
    }
  }
  const idx = new Set<number>([iMinSpread, iMinRes]);
  if (front.length <= 5) front.forEach((_, i) => idx.add(i));
  else {
    if (iKnee > 0) idx.add(iKnee);
    // 남는 자리는 양쪽 구간 가운데로 채운다 (최대 5개)
    const mid = iKnee > 0 ? iKnee : Math.floor(iMinRes / 2);
    for (const i of [Math.floor((iMinSpread + mid) / 2), Math.floor((mid + iMinRes) / 2)]) if (idx.size < 5) idx.add(i);
  }
  const out = [...idx].map((i) => ({ ...front[i], tags: [] as Candidate["tags"] }));
  tag(out, iKnee > 0 ? front[iKnee] : undefined);
  return out.sort((a, b) => a.residual - b.residual);
}

function tag(list: Candidate[], knee?: Candidate) {
  if (!list.length) return;
  const minRes = list.reduce((a, b) => (b.residual < a.residual ? b : a));
  const minSpread = list.reduce((a, b) => (b.spread < a.spread ? b : a));
  minRes.tags.push("min-residual");
  if (minSpread !== minRes) minSpread.tags.push("min-spread");
  if (knee) {
    const k = list.find((c) => c.spread === knee.spread && c.residual === knee.residual);
    if (k && k !== minRes && k !== minSpread) k.tags.push("knee");
  }
}

/** 고른 후보를 행에 적용 — 그 줄의 끝전 지정은 지운다 */
export function applyCandidate<T extends PlanRow>(rows: T[], cand: Candidate): T[] {
  return rows.map((r) => (r.key in cand.rates ? { ...r, rateBp: cand.rates[r.key], amountOverride: null } : r));
}
