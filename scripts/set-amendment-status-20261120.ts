// v1.9.0 — 기존 협약변경의 기관 신청 상태 채우기: 최초 편성 세목 배분 = 승인, 2026-07-09 협약변경 = 반려(보완 후 재신청 예정)
// 사용: tsx scripts/set-amendment-status-20261120.ts [--apply]   (기본 dry-run, 이미 값이 있으면 건너뜀)
import "dotenv/config";
import { createPrisma } from "../src/lib/db";

const PROJECT_CODE = "RS-2026-25583687";
const SET: Record<string, "APPROVED" | "REJECTED"> = { "최초 편성 세목 배분": "APPROVED", "2026-07-09 협약변경": "REJECTED" };

async function main() {
  const apply = process.argv.includes("--apply");
  const p = createPrisma();
  try {
    const list = await p.budgetAmendment.findMany({
      where: { projectYear: { yearNo: 1, project: { code: PROJECT_CODE } }, title: { in: Object.keys(SET) } },
      select: { id: true, title: true, submitStatus: true },
    });
    for (const a of list) {
      const want = SET[a.title];
      if (a.submitStatus) {
        console.log(`${a.title}: 이미 ${a.submitStatus} — 건너뜀`);
        continue;
      }
      console.log(`${a.title}: (작성 중) → ${want}${apply ? "" : " (dry-run)"}`);
      if (apply) await p.budgetAmendment.update({ where: { id: a.id }, data: { submitStatus: want, submitAt: new Date() } });
    }
    if (list.length !== Object.keys(SET).length) console.warn(`⚠ 찾은 협약변경 ${list.length}건 (예상 ${Object.keys(SET).length}건)`);
  } finally {
    await p.$disconnect();
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
