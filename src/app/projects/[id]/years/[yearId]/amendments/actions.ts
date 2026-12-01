"use server";

// 협약변경 — 작성(초안 저장) → 반영(장부에 조정 레코드 추가) → 필요하면 반영 취소(그 레코드만 삭제).
// 원 편성 레코드는 절대 고치지 않는다 (복식부기식).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { idOf } from "@/lib/ids";
import { isSubmitStatus, lineKey, review, submitInfo, type AmendLine } from "@/lib/amendment";
import { loadLedgerState, prefillLines } from "@/lib/amendment-server";
import { findOrCreateDetail, findOrCreateItem, findOrCreateSub } from "@/lib/categories";
import { nextSeqNo } from "@/lib/seq";
import { sameCategoryName } from "@/lib/budgetStandard";

export type ActResult = { ok: true; text?: string } | { ok: false; error: string };

const fmt = (v: number) => v.toLocaleString("ko-KR");

async function yearOf(projectYearId: string) {
  return prisma.projectYear.findUnique({ where: { id: projectYearId }, select: { id: true, projectId: true } });
}
function paths(projectId: string, yearId: string, amendmentId?: string) {
  revalidatePath(`/projects/${projectId}/years/${yearId}/amendments`);
  if (amendmentId) revalidatePath(`/projects/${projectId}/years/${yearId}/amendments/${amendmentId}`);
  revalidatePath(`/projects/${projectId}/years/${yearId}/ledger`);
  revalidatePath(`/projects/${projectId}/years/${yearId}/budget`);
  revalidatePath("/budgets");
  revalidatePath("/researchers/participation");
}

/** 새 협약변경 초안 — 현재 편성으로 채워서 만들고 편집 화면으로 */
export async function createAmendment(fd: FormData): Promise<void> {
  const projectYearId = idOf(fd.get("projectYearId"));
  if (!projectYearId) return;
  const year = await yearOf(projectYearId);
  if (!year) return;
  // 승인 전 협약변경이 있으면 새로 만들지 않고 그 건으로 (두 건이 동시에 걸리면 결국 합쳐야 하므로)
  const pending = await pendingAmendment(projectYearId);
  if (pending) redirect(`/projects/${year.projectId}/years/${projectYearId}/amendments/${pending.id}${pending.status === "APPLIED" ? "?edit=1" : ""}`);
  const lines = await prefillLines(projectYearId);
  const today = new Date();
  const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const a = await prisma.budgetAmendment.create({
    data: {
      projectYearId,
      title: `${ymd} 협약변경`,
      effectiveDate: new Date(ymd),
      lines: { create: lines.map((l, i) => ({ ...l, inLedger: l.inLedger || null, sortOrder: i })) },
    },
  });
  paths(year.projectId, projectYearId, a.id);
  redirect(`/projects/${year.projectId}/years/${projectYearId}/amendments/${a.id}`);
}

/** 아직 승인되지 않은 협약변경 (작성 중·신청함·반려) — 있으면 새로 만들지 않고 이 건을 수정한다 */
export async function pendingAmendment(projectYearId: string) {
  return prisma.budgetAmendment.findFirst({
    where: { projectYearId, OR: [{ submitStatus: null }, { submitStatus: { not: "APPROVED" } }] },
    orderBy: { createdAt: "desc" },
    select: { id: true, title: true, status: true, submitStatus: true },
  });
}

/** 기관 신청 상태 바꾸기 (작성 중 → 신청함 → 반려/승인) */
export async function setSubmitStatus(amendmentId: string, value: string): Promise<ActResult> {
  const id = idOf(amendmentId);
  if (!id) return { ok: false, error: "잘못된 협약변경입니다." };
  if (!isSubmitStatus(value)) return { ok: false, error: "알 수 없는 상태입니다." };
  const a = await prisma.budgetAmendment.findUnique({ where: { id }, select: { status: true, projectYearId: true, projectYear: { select: { projectId: true } } } });
  if (!a) return { ok: false, error: "협약변경을 찾을 수 없습니다." };
  if (value === "APPROVED" && a.status !== "APPLIED") return { ok: false, error: "승인 처리 전에 먼저 장부에 반영하세요." };
  await prisma.budgetAmendment.update({ where: { id }, data: { submitStatus: value || null, submitAt: new Date() } });
  paths(a.projectYear.projectId, a.projectYearId, id);
  return { ok: true, text: `신청 상태를 "${submitInfo(value).label}"(으)로 바꿨습니다.` };
}

type SaveInput = {
  amendmentId: string;
  title: string;
  effectiveDate: string;
  reason: string;
  lines: Omit<AmendLine, "key">[];
};

export async function saveAmendment(input: SaveInput): Promise<ActResult> {
  const id = idOf(input.amendmentId);
  if (!id) return { ok: false, error: "잘못된 협약변경입니다." };
  const a = await prisma.budgetAmendment.findUnique({ where: { id }, select: { status: true, projectYearId: true, projectYear: { select: { projectId: true } } } });
  if (!a) return { ok: false, error: "협약변경을 찾을 수 없습니다." };
  if (a.status !== "DRAFT") return { ok: false, error: "반영된 협약변경은 고칠 수 없습니다. 반영 취소 후 고치세요." };
  if (!input.title.trim()) return { ok: false, error: "제목을 넣으세요." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveDate)) return { ok: false, error: "변경 기준일을 넣으세요." };
  for (const [i, l] of input.lines.entries()) {
    if (!l.itemName?.trim()) return { ok: false, error: `${i + 1}번째 줄: 비목을 넣으세요.` };
    if (!Number.isInteger(l.beforeAmt) || !Number.isInteger(l.afterAmt) || l.beforeAmt < 0 || l.afterAmt < 0)
      return { ok: false, error: `${i + 1}번째 줄: 금액은 0 이상의 정수(원)여야 합니다.` };
    if (l.fundType !== "CASH" && l.fundType !== "IN_KIND") return { ok: false, error: `${i + 1}번째 줄: 현금/현물을 고르세요.` };
    if (l.inLedger && l.fundType !== "CASH") return { ok: false, error: `${i + 1}번째 줄: 현물은 장부에 반영할 수 없습니다.` };
  }
  await prisma.$transaction([
    prisma.budgetAmendmentLine.deleteMany({ where: { amendmentId: id } }),
    prisma.budgetAmendmentLine.createMany({
      data: input.lines.map((l, i) => ({
        amendmentId: id,
        itemName: l.itemName.trim(),
        subName: l.subName?.trim() || null,
        detailName: l.detailName?.trim() || null,
        fundType: l.fundType,
        inLedger: l.inLedger || null,
        beforeAmt: l.beforeAmt,
        afterAmt: l.afterAmt,
        note: l.note?.trim() || null,
        sortOrder: i,
      })),
    }),
    prisma.budgetAmendment.update({
      where: { id },
      data: { title: input.title.trim(), effectiveDate: new Date(input.effectiveDate), reason: input.reason.trim() || null },
    }),
  ]);
  paths(a.projectYear.projectId, a.projectYearId, id);
  return { ok: true, text: "저장했습니다." };
}

/** 반영 — 장부 줄의 증감만큼 조정 레코드 추가. 변경 전 금액이 지금 장부와 다르면 막는다 */
export async function applyAmendment(amendmentId: string): Promise<ActResult> {
  const id = idOf(amendmentId);
  if (!id) return { ok: false, error: "잘못된 협약변경입니다." };
  const a = await prisma.budgetAmendment.findUnique({
    where: { id },
    include: { lines: { orderBy: { sortOrder: "asc" } }, projectYear: { select: { projectId: true } } },
  });
  if (!a) return { ok: false, error: "협약변경을 찾을 수 없습니다." };
  if (a.status !== "DRAFT") return { ok: false, error: "이미 반영됐습니다." };

  const state = await loadLedgerState(a.projectYearId);
  const lines: AmendLine[] = a.lines.map((l) => ({
    key: l.id,
    itemName: l.itemName,
    subName: l.subName,
    detailName: l.detailName,
    fundType: l.fundType === "IN_KIND" ? "IN_KIND" : "CASH",
    inLedger: !!l.inLedger,
    beforeAmt: l.beforeAmt,
    afterAmt: l.afterAmt,
    note: l.note,
  }));
  const errors = review(lines, state.spentBySub, state.spentByItem).filter((f) => f.level === "error");
  if (errors.length) return { ok: false, error: errors.map((e) => e.text).join(" / ") };

  // 변경 전 금액이 지금 장부 편성과 같은지 (초안 작성 뒤 장부가 바뀌었으면 다시 불러와야 함)
  const ledgerLines = lines.filter((l) => l.inLedger);
  const mismatch = ledgerLines.filter((l) => (state.alloc.get(lineKey(l.itemName, l.subName, l.detailName))?.amount ?? 0) !== l.beforeAmt);
  if (mismatch.length) {
    return {
      ok: false,
      error: `변경 전 금액이 지금 장부 편성과 다릅니다: ${mismatch
        .map((l) => `${[l.itemName, l.subName, l.detailName].filter(Boolean).join(" > ")} ${fmt(l.beforeAmt)} ≠ ${fmt(state.alloc.get(lineKey(l.itemName, l.subName, l.detailName))?.amount ?? 0)}`)
        .join(", ")}. "변경 전 다시 불러오기"를 누르세요.`,
    };
  }

  const changes = ledgerLines.filter((l) => l.afterAmt !== l.beforeAmt);
  let seq = (await nextSeqNo(a.projectYearId)) - 1;
  for (const l of changes) {
    const delta = l.afterAmt - l.beforeAmt;
    const bi = await findOrCreateItem(prisma, l.itemName);
    const bs = l.subName ? await findOrCreateSub(prisma, bi.id, l.subName) : null;
    const bd = bs && l.detailName ? await findOrCreateDetail(prisma, bs.id, l.detailName) : null;
    const path = [l.itemName, l.subName, l.detailName].filter(Boolean).join(" > ");
    await prisma.transaction.create({
      data: {
        projectYearId: a.projectYearId,
        seqNo: ++seq,
        date: a.effectiveDate,
        status: "완료",
        direction: delta > 0 ? "IN" : "OUT",
        amount: Math.abs(delta),
        vatRate: 0,
        vatAmount: 0,
        description: `${delta > 0 ? "편성 증액" : "편성 감액"}-${path} [${a.title}] ${fmt(l.beforeAmt)}→${fmt(l.afterAmt)}`,
        budgetAdjust: true,
        amendmentId: a.id,
        budgetItemId: bi.id,
        budgetSubItemId: bs?.id ?? null,
        budgetDetailItemId: bd?.id ?? null,
      },
    });
  }
  await prisma.budgetAmendment.update({ where: { id }, data: { status: "APPLIED", appliedAt: new Date() } });
  await syncPersonnelInKind(a.projectYearId);
  paths(a.projectYear.projectId, a.projectYearId, id);
  return { ok: true, text: `반영했습니다 — 조정 레코드 ${changes.length}건 추가.` };
}

/** 반영 취소 — 이 협약변경이 만든 조정 레코드만 지우고 초안으로 되돌린다. 뒤에 반영된 협약변경이 있으면 막는다 */
export async function unapplyAmendment(amendmentId: string): Promise<ActResult> {
  const id = idOf(amendmentId);
  if (!id) return { ok: false, error: "잘못된 협약변경입니다." };
  const a = await prisma.budgetAmendment.findUnique({ where: { id }, include: { projectYear: { select: { projectId: true } } } });
  if (!a || a.status !== "APPLIED") return { ok: false, error: "반영된 협약변경이 아닙니다." };
  const later = await prisma.budgetAmendment.count({
    where: { projectYearId: a.projectYearId, status: "APPLIED", id: { not: id }, appliedAt: { gt: a.appliedAt ?? new Date(0) } },
  });
  if (later) return { ok: false, error: "이 뒤에 반영된 협약변경이 있습니다. 나중 것부터 반영 취소하세요." };
  const del = await prisma.transaction.deleteMany({ where: { amendmentId: id, budgetAdjust: true } });
  await prisma.budgetAmendment.update({ where: { id }, data: { status: "DRAFT", appliedAt: null } });
  await syncPersonnelInKind(a.projectYearId);
  paths(a.projectYear.projectId, a.projectYearId, id);
  return { ok: true, text: `반영 취소했습니다 — 조정 레코드 ${del.count}건 삭제.` };
}

type ReviseLine = Omit<AmendLine, "key"> & { id: string | null };

/**
 * 반영된 협약변경 수정(반려·보완) — 반영 취소 없이 "변경 후"를 고친다.
 * 기존 조정 레코드는 그대로 두고, (새 변경 후 − 지금 반영된 변경 후) 만큼 정정 조정 레코드를 추가한다.
 * 기존 줄의 비목·세목·구분·장부 여부·변경 전은 바꿀 수 없고(대비표의 "변경 전"은 원래 값 유지), 줄 추가는 된다.
 */
export async function reviseAmendment(input: { amendmentId: string; title: string; effectiveDate: string; reason: string; lines: ReviseLine[] }): Promise<ActResult> {
  const id = idOf(input.amendmentId);
  if (!id) return { ok: false, error: "잘못된 협약변경입니다." };
  const a = await prisma.budgetAmendment.findUnique({
    where: { id },
    include: { lines: { orderBy: { sortOrder: "asc" } }, projectYear: { select: { projectId: true } }, transactions: { select: { description: true } } },
  });
  if (!a) return { ok: false, error: "협약변경을 찾을 수 없습니다." };
  if (a.status !== "APPLIED") return { ok: false, error: "반영된 협약변경만 수정할 수 있습니다. 초안은 그냥 고치고 저장하세요." };
  if (a.submitStatus === "APPROVED") return { ok: false, error: "승인된 협약변경은 수정할 수 없습니다. 바꿔야 하면 새 협약변경을 만드세요." };
  const later = await prisma.budgetAmendment.count({
    where: { projectYearId: a.projectYearId, status: "APPLIED", id: { not: id }, appliedAt: { gt: a.appliedAt ?? new Date(0) } },
  });
  if (later) return { ok: false, error: "이 뒤에 반영된 협약변경이 있어 수정할 수 없습니다. 가장 나중 협약변경만 수정할 수 있습니다." };
  if (!input.title.trim()) return { ok: false, error: "제목을 넣으세요." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveDate)) return { ok: false, error: "변경 기준일을 넣으세요." };

  const old = new Map(a.lines.map((l) => [l.id, l]));
  const keptIds = new Set(input.lines.map((l) => l.id).filter(Boolean));
  const dropped = a.lines.filter((l) => !keptIds.has(l.id));
  if (dropped.length) return { ok: false, error: `반영된 줄은 지울 수 없습니다 (${dropped.map((l) => [l.itemName, l.subName, l.detailName].filter(Boolean).join(" > ")).join(", ")}). 변경 후를 변경 전과 같게 두세요.` };

  const state = await loadLedgerState(a.projectYearId);
  // 최종 줄 — 기존 줄은 이름·구분·변경 전을 저장된 값으로 고정, 새 줄의 장부 변경 전은 지금 장부 편성
  const lines: (AmendLine & { id: string | null; current: number })[] = [];
  for (const [i, l] of input.lines.entries()) {
    if (!Number.isInteger(l.afterAmt) || l.afterAmt < 0) return { ok: false, error: `${i + 1}번째 줄: 금액은 0 이상의 정수(원)여야 합니다.` };
    const o = l.id ? old.get(l.id) : undefined;
    if (l.id && !o) return { ok: false, error: `${i + 1}번째 줄을 찾을 수 없습니다. 새로고침하세요.` };
    if (o) {
      const fund = o.fundType === "IN_KIND" ? "IN_KIND" : "CASH";
      lines.push({ id: o.id, key: o.id, itemName: o.itemName, subName: o.subName, detailName: o.detailName, fundType: fund, inLedger: !!o.inLedger, beforeAmt: o.beforeAmt, afterAmt: l.afterAmt, note: l.note?.trim() || null, current: o.afterAmt });
      continue;
    }
    if (!l.itemName?.trim()) return { ok: false, error: `${i + 1}번째 줄: 비목을 넣으세요.` };
    if (l.fundType !== "CASH" && l.fundType !== "IN_KIND") return { ok: false, error: `${i + 1}번째 줄: 현금/현물을 고르세요.` };
    const inLedger = l.fundType === "CASH" && !!l.inLedger;
    const item = l.itemName.trim();
    const sub = l.subName?.trim() || null;
    const detail = l.detailName?.trim() || null;
    const before = inLedger ? state.alloc.get(lineKey(item, sub, detail))?.amount ?? 0 : l.beforeAmt;
    if (!Number.isInteger(before) || before < 0) return { ok: false, error: `${i + 1}번째 줄: 변경 전 금액이 잘못됐습니다.` };
    lines.push({ id: null, key: `new-${i}`, itemName: item, subName: sub, detailName: detail, fundType: l.fundType, inLedger, beforeAmt: before, afterAmt: l.afterAmt, note: l.note?.trim() || null, current: before });
  }

  const errors = review(lines, state.spentBySub, state.spentByItem).filter((f) => f.level === "error");
  if (errors.length) return { ok: false, error: errors.map((e) => e.text).join(" / ") };

  // 장부가 이 협약변경 반영 뒤 그대로인지 — 장부 줄의 지금 편성 = 반영된 변경 후 여야 정정 금액이 맞다
  const mismatch = lines.filter((l) => l.inLedger && (state.alloc.get(lineKey(l.itemName, l.subName, l.detailName))?.amount ?? 0) !== l.current);
  if (mismatch.length) {
    return {
      ok: false,
      error: `이 협약변경 반영 뒤 장부 편성이 바뀌었습니다: ${mismatch
        .map((l) => `${[l.itemName, l.subName, l.detailName].filter(Boolean).join(" > ")} 반영값 ${fmt(l.current)} ≠ 장부 ${fmt(state.alloc.get(lineKey(l.itemName, l.subName, l.detailName))?.amount ?? 0)}`)
        .join(", ")}`,
    };
  }

  const changes = lines.filter((l) => l.inLedger && l.afterAmt !== l.current);
  const offChanged = lines.some((l) => !l.inLedger && (l.id ? l.afterAmt !== l.current : true));
  const metaChanged = input.title.trim() !== a.title || input.reason.trim() !== (a.reason ?? "") || input.effectiveDate !== a.effectiveDate.toISOString().slice(0, 10);
  if (!changes.length && !offChanged && !metaChanged) return { ok: false, error: "바뀐 내용이 없습니다." };

  const rev = 1 + a.transactions.reduce((m, t) => Math.max(m, Number(/ 수정(\d+)\]/.exec(t.description ?? "")?.[1] ?? 0)), 0);
  const title = input.title.trim();
  const effectiveDate = new Date(input.effectiveDate);
  let seq = (await nextSeqNo(a.projectYearId)) - 1;
  const txData = [];
  for (const l of changes) {
    const delta = l.afterAmt - l.current;
    const bi = await findOrCreateItem(prisma, l.itemName);
    const bs = l.subName ? await findOrCreateSub(prisma, bi.id, l.subName) : null;
    const bd = bs && l.detailName ? await findOrCreateDetail(prisma, bs.id, l.detailName) : null;
    const path = [l.itemName, l.subName, l.detailName].filter(Boolean).join(" > ");
    txData.push({
      projectYearId: a.projectYearId,
      seqNo: ++seq,
      date: effectiveDate,
      status: "완료",
      direction: delta > 0 ? "IN" : "OUT",
      amount: Math.abs(delta),
      vatRate: 0,
      vatAmount: 0,
      description: `${delta > 0 ? "편성 증액" : "편성 감액"}-${path} [${title} 수정${rev}] ${fmt(l.current)}→${fmt(l.afterAmt)}`,
      budgetAdjust: true,
      amendmentId: a.id,
      budgetItemId: bi.id,
      budgetSubItemId: bs?.id ?? null,
      budgetDetailItemId: bd?.id ?? null,
    });
  }
  await prisma.$transaction([
    ...txData.map((data) => prisma.transaction.create({ data })),
    ...lines.map((l, i) =>
      l.id
        ? prisma.budgetAmendmentLine.update({ where: { id: l.id }, data: { afterAmt: l.afterAmt, note: l.note, sortOrder: i } })
        : prisma.budgetAmendmentLine.create({
            data: { amendmentId: id, itemName: l.itemName, subName: l.subName, detailName: l.detailName, fundType: l.fundType, inLedger: l.inLedger || null, beforeAmt: l.beforeAmt, afterAmt: l.afterAmt, note: l.note, sortOrder: i },
          }),
    ),
    prisma.budgetAmendment.update({ where: { id }, data: { title, effectiveDate, reason: input.reason.trim() || null } }),
  ]);
  await syncPersonnelInKind(a.projectYearId);
  paths(a.projectYear.projectId, a.projectYearId, id);
  return { ok: true, text: changes.length ? `수정했습니다 — 정정 조정 레코드 ${changes.length}건 추가 (수정${rev}).` : "수정했습니다 (장부 금액 변동 없음)." };
}

/** 초안의 장부 줄 "변경 전"을 지금 장부 편성으로 다시 채운다 (변경 후는 그대로, 장부에 새로 생긴 키는 추가) */
export async function reloadBefore(amendmentId: string): Promise<ActResult> {
  const id = idOf(amendmentId);
  if (!id) return { ok: false, error: "잘못된 협약변경입니다." };
  const a = await prisma.budgetAmendment.findUnique({ where: { id }, include: { lines: true, projectYear: { select: { projectId: true } } } });
  if (!a || a.status !== "DRAFT") return { ok: false, error: "초안만 다시 불러올 수 있습니다." };
  const { alloc } = await loadLedgerState(a.projectYearId);
  const seen = new Set<string>();
  let changed = 0;
  for (const l of a.lines.filter((x) => x.inLedger)) {
    const k = lineKey(l.itemName, l.subName, l.detailName);
    seen.add(k);
    const cur = alloc.get(k)?.amount ?? 0;
    if (cur !== l.beforeAmt) {
      await prisma.budgetAmendmentLine.update({ where: { id: l.id }, data: { beforeAmt: cur } });
      changed++;
    }
  }
  let added = 0;
  const base = a.lines.length;
  for (const [k, v] of alloc) {
    if (seen.has(k) || v.amount === 0) continue;
    await prisma.budgetAmendmentLine.create({
      data: { amendmentId: id, itemName: v.itemName, subName: v.subName, detailName: v.detailName, fundType: "CASH", inLedger: true, beforeAmt: v.amount, afterAmt: v.amount, sortOrder: base + added },
    });
    added++;
  }
  paths(a.projectYear.projectId, a.projectYearId, id);
  return { ok: true, text: `변경 전 금액을 다시 불러왔습니다 (바뀐 줄 ${changed} · 추가 ${added}).` };
}

export async function deleteAmendment(amendmentId: string): Promise<ActResult> {
  const id = idOf(amendmentId);
  if (!id) return { ok: false, error: "잘못된 협약변경입니다." };
  const a = await prisma.budgetAmendment.findUnique({ where: { id }, select: { status: true, projectYearId: true, projectYear: { select: { projectId: true } } } });
  if (!a) return { ok: false, error: "협약변경을 찾을 수 없습니다." };
  if (a.status !== "DRAFT") return { ok: false, error: "반영된 협약변경은 반영 취소 후 지울 수 있습니다." };
  await prisma.budgetAmendment.delete({ where: { id } });
  paths(a.projectYear.projectId, a.projectYearId);
  redirect(`/projects/${a.projectYear.projectId}/years/${a.projectYearId}/amendments`);
}

/** 참여율 계산의 현물 인건비 목표를 마지막 반영 협약변경의 현물 인건비로 맞춘다 */
async function syncPersonnelInKind(projectYearId: string) {
  const last = await prisma.budgetAmendment.findFirst({
    where: { projectYearId, status: "APPLIED" },
    orderBy: [{ effectiveDate: "desc" }, { appliedAt: "desc" }],
    include: { lines: true },
  });
  if (!last) return;
  const lines = last.lines.filter((l) => l.fundType === "IN_KIND" && sameCategoryName(l.itemName, "인건비"));
  if (!lines.length) return;
  await prisma.projectYear.update({ where: { id: projectYearId }, data: { personnelInKindTarget: lines.reduce((s, l) => s + l.afterAmt, 0) } });
}
