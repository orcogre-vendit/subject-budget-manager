// 참여율 "잔액 최소" 파레토 탐색 검증 — npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { baseAmount, rowAmount, type PlanRow } from "./participation";
import { applyCandidate, paretoRates, type Candidate } from "./participation-search";

const row = (key: string, fundType: PlanRow["fundType"], salary: number, months: number, rateBp: number, locked = false): PlanRow => ({
  key,
  researcherId: key.split(":")[0],
  fundType,
  startMonth: "2026-06",
  endMonth: `${2026 + Math.floor((5 + months - 1) / 12)}-${String(((5 + months - 1) % 12) + 1).padStart(2, "0")}`,
  baseSalary: salary,
  rateBp,
  locked,
});

// 케이스 1·2 의 같은 계획 (현금 + 현물). 임채성은 6~9월 4개월만 현금 100% 고정, 현물 0% 고정
const plan = (): PlanRow[] => [
  { ...row("임채성:c", "CASH", 83_000_000, 4, 10000, true) },
  row("김윤후:c", "CASH", 50_000_000, 9, 100),
  row("박수연:c", "CASH", 93_000_000, 9, 100),
  row("유성근:c", "CASH", 75_000_000, 9, 100),
  row("최예지:c", "CASH", 64_500_000, 9, 100),
  { ...row("임채성:k", "IN_KIND", 83_000_000, 4, 0, true) },
  row("유성근:k", "IN_KIND", 75_000_000, 9, 1400),
  row("박수연:k", "IN_KIND", 93_000_000, 9, 1400),
  row("최예지:k", "IN_KIND", 64_500_000, 9, 1400),
  row("김윤후:k", "IN_KIND", 50_000_000, 9, 1400),
];

const spreadOf = (rates: number[]) => Math.max(...rates) - Math.min(...rates);

function assertFrontValid(front: Candidate[]) {
  for (const a of front)
    for (const b of front) {
      if (a === b) continue;
      const dominates = a.residual <= b.residual && a.spread <= b.spread && (a.residual < b.residual || a.spread < b.spread);
      assert.ok(!dominates, `프론트 안에서 지배당하는 해: (${b.residual}, ${b.spread}) ← (${a.residual}, ${a.spread})`);
    }
}

function check(rows: PlanRow[], fund: PlanRow["fundType"], target: number, cand: Candidate) {
  const applied = applyCandidate(rows, cand);
  const total = applied.filter((r) => r.fundType === fund).reduce((s, r) => s + rowAmount(r), 0);
  assert.ok(total <= target, "목표 초과");
  assert.equal(target - total, cand.residual, "잔액 계산이 화면 계산(rowAmount)과 다름");
  // 사람별 참여율 합 ≤ 100%
  const per = new Map<string, number>();
  for (const r of applied) per.set(r.researcherId, (per.get(r.researcherId) ?? 0) + r.rateBp);
  for (const [who, bp] of per) assert.ok(bp <= 10000, `${who} 참여율 합 ${bp} > 100%`);
  return applied;
}

test("케이스 0 — 예시 해의 계상액이 화면 계산식과 같다 (버림)", () => {
  const r = row("김윤후:c", "CASH", 50_000_000, 9, 107);
  assert.equal(baseAmount(r), 401_250);
  assert.equal(baseAmount({ ...row("박수연:c", "CASH", 93_000_000, 9, 115) }), 802_125);
  assert.equal(baseAmount({ ...row("임채성:c", "CASH", 83_000_000, 4, 10000) }), 27_666_666);
});

test("케이스 1 — 현금 30,000,000: 잔액 9원, 편차는 예시 해(1.07~1.15 → 0.08%p) 이하", () => {
  const rows = plan();
  const t0 = performance.now();
  const res = paretoRates(rows, "CASH", 30_000_000, 1, rowAmount);
  const ms = performance.now() - t0;
  assert.ok(res.ok, !res.ok ? res.reason : "");
  if (!res.ok) return;
  assert.equal(res.minResidual, 9);
  const best = res.picks[0];
  assert.equal(best.residual, 9);
  assert.ok(best.tags.includes("min-residual"));
  assert.ok(best.spread <= spreadOf([107, 115, 108, 108]), `편차 ${best.spread}bp`);
  assert.ok(res.front.some((c) => c.residual === 9), "프론트에 잔액 9원 해가 없음");
  assertFrontValid(res.front);
  check(rows, "CASH", 30_000_000, best);
  assert.ok(ms < 200, `${ms.toFixed(0)}ms`);
});

test("케이스 2 — 현물 30,600,000: 잔액 0원, 편차는 예시 해(14.34~14.49 → 0.15%p) 이하", () => {
  const rows = plan();
  const t0 = performance.now();
  const res = paretoRates(rows, "IN_KIND", 30_600_000, 1, rowAmount);
  const ms = performance.now() - t0;
  assert.ok(res.ok, !res.ok ? res.reason : "");
  if (!res.ok) return;
  assert.equal(res.minResidual, 0);
  const best = res.picks[0];
  assert.equal(best.residual, 0);
  assert.ok(best.spread <= spreadOf([1446, 1449, 1434, 1446]), `편차 ${best.spread}bp`);
  assert.ok(res.front.some((c) => c.residual === 0), "프론트에 잔액 0원 해가 없음");
  assertFrontValid(res.front);
  check(rows, "IN_KIND", 30_600_000, best);
  assert.ok(ms < 200, `${ms.toFixed(0)}ms`);
});

test("대표 해는 3~5개(프론트가 그보다 짧으면 전부), 첫 번째가 잔액 최소", () => {
  for (const [fund, target] of [["CASH", 30_000_000], ["IN_KIND", 30_600_000]] as const) {
    const res = paretoRates(plan(), fund, target, 1, rowAmount);
    assert.ok(res.ok);
    if (!res.ok) continue;
    assert.ok(res.picks.length >= Math.min(3, res.front.length) && res.picks.length <= 5);
    assert.equal(res.picks[0].residual, res.minResidual);
    for (const p of res.picks) assert.ok(res.front.some((f) => f.spread === p.spread && f.residual === p.residual), "대표 해가 프론트 밖");
    if (res.front.length >= 3) assert.ok(res.picks.some((p) => p.tags.includes("knee")), "무릎점 표시가 없음");
    assert.ok(res.picks.some((p) => p.tags.includes("min-spread")) || res.front.length === 1);
  }
});

test("사람이 많아도(8명) 200ms 안, 목표 초과·100% 초과 없음", () => {
  const rows: PlanRow[] = Array.from({ length: 8 }, (_, i) => row(`p${i}:c`, "CASH", 48_000_000 + i * 7_300_000, 9 + (i % 3), 300));
  const t0 = performance.now();
  const res = paretoRates(rows, "CASH", 41_234_567, 1, rowAmount);
  const ms = performance.now() - t0;
  assert.ok(res.ok);
  if (!res.ok) return;
  assertFrontValid(res.front);
  check(rows, "CASH", 41_234_567, res.picks[0]);
  assert.ok(ms < 200, `${ms.toFixed(0)}ms`);
});

test("고정 줄이 목표보다 크면 안내", () => {
  const res = paretoRates([row("a:c", "CASH", 100_000_000, 12, 10000, true), row("b:c", "CASH", 50_000_000, 12, 0)], "CASH", 1_000_000, 1, rowAmount);
  assert.equal(res.ok, false);
});
