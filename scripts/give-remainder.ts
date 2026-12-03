// 참여율 계획의 잔액을 특정 연구원 계상액에 넣는다 — 화면의 "💰 잔액 넣어주기"와 같은 함수(giveRemainder).
// 사용: tsx scripts/give-remainder.ts <projectYearId> <연구원 이름> [--apply]   (기본 dry-run, 현금·현물 둘 다)
import "dotenv/config";
import { createPrisma } from "../src/lib/db";
import { giveRemainder, rowAmount, type FundType, type PlanRow } from "../src/lib/participation";

async function main() {
  const [yearId, name] = process.argv.slice(2);
  const apply = process.argv.includes("--apply");
  if (!yearId || !name) throw new Error("사용: tsx scripts/give-remainder.ts <projectYearId> <연구원 이름> [--apply]");
  const p = createPrisma();
  try {
    const year = await p.projectYear.findUnique({ where: { id: yearId }, select: { personnelCashTarget: true, personnelInKindTarget: true, project: { select: { code: true } } } });
    if (!year) throw new Error("연차를 찾지 못했습니다.");
    const plans = await p.participation.findMany({ where: { projectYearId: yearId }, include: { researcher: { select: { name: true } } }, orderBy: [{ fundType: "asc" }, { sortOrder: "asc" }] });
    let rows: PlanRow[] = plans.map((r) => ({ key: r.id, researcherId: r.researcherId, fundType: r.fundType === "IN_KIND" ? "IN_KIND" : "CASH", startMonth: r.startMonth, endMonth: r.endMonth, baseSalary: r.baseSalary, rateBp: r.rateBp, locked: !!r.rateLocked, amountOverride: r.amountOverride }));
    const targets: Record<FundType, number | null> = { CASH: year.personnelCashTarget, IN_KIND: year.personnelInKindTarget };
    const changed: string[] = [];
    for (const f of ["CASH", "IN_KIND"] as FundType[]) {
      const target = targets[f];
      const who = plans.find((r) => r.fundType === f && r.researcher.name === name);
      if (target == null || !who) {
        console.log(`${f}: 목표 또는 ${name} 줄이 없어 건너뜀`);
        continue;
      }
      const before = rows.filter((r) => r.fundType === f).reduce((s, r) => s + rowAmount(r), 0);
      const res = giveRemainder(rows, f, target, who.id);
      if (!res.ok) throw new Error(`${f}: ${res.reason}`);
      rows = res.rows;
      const r = rows.find((x) => x.key === who.id)!;
      console.log(`${year.project.code} ${f}: 목표 ${target.toLocaleString("ko-KR")} − 합계 ${before.toLocaleString("ko-KR")} = 잔액 ${res.extra}원 → ${name} 계상액 ${rowAmount(r).toLocaleString("ko-KR")} (연봉 ${r.baseSalary.toLocaleString("ko-KR")}, 참여율 그대로)`);
      changed.push(who.id);
    }
    if (!apply) return console.log("(dry-run — 반영하려면 --apply)");
    for (const id of changed) {
      const r = rows.find((x) => x.key === id)!;
      await p.participation.update({ where: { id }, data: { amountOverride: r.amountOverride ?? null, rateLocked: true } });
    }
    console.log(`반영: ${changed.length}줄`);
  } finally {
    await p.$disconnect();
  }
}

main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
