import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { won, ymd } from "@/lib/format";
import { setProjectHidden } from "./actions";

export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  const all = await prisma.project.findMany({
    orderBy: [{ active: "desc" }, { code: "desc" }, { createdAt: "desc" }],
    include: {
      years: { select: { id: true, budgetCash: true }, orderBy: { yearNo: "asc" } },
    },
  });

  const projects = all.filter((p) => !p.hiddenAt);
  const hidden = all.filter((p) => p.hiddenAt);

  return (
    <div className="mx-auto min-w-0 w-full max-w-6xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">과제 관리</h1>
          <p className="mt-1 text-sm text-slate-500">총 {projects.length}건{hidden.length ? ` · 숨긴 과제 ${hidden.length}건` : ""}</p>
        </div>
        <Link
          href="/projects/new"
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700"
        >
          + 새 과제
        </Link>
      </div>

      {projects.length === 0 ? (
        <p className="mt-6 rounded-lg bg-slate-100 px-4 py-8 text-center text-sm text-slate-500">
          등록된 과제가 없습니다. 우측 상단에서 추가하세요.
        </p>
      ) : (
        <>
        <div className="mt-6 hidden overflow-x-auto rounded-xl border border-slate-200 bg-white md:block">
          <table className="min-w-[1120px] w-full table-fixed text-sm">
            <colgroup>
              <col className="w-[125px]" />
              <col className="w-[320px]" />
              <col className="w-[90px]" />
              <col className="w-[85px]" />
              <col className="w-[150px]" />
              <col className="w-[55px]" />
              <col className="w-[125px]" />
              <col className="w-[110px]" />
              <col className="w-[60px]" />
            </colgroup>
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs text-slate-500">
                <th className="px-4 py-3 font-medium">과제번호</th>
                <th className="px-4 py-3 font-medium">과제명</th>
                <th className="px-4 py-3 font-medium">연구책임</th>
                <th className="px-4 py-3 font-medium">진행상태</th>
                <th className="px-4 py-3 font-medium">연구기간</th>
                <th className="px-4 py-3 text-center font-medium">연차</th>
                <th className="px-4 py-3 text-right font-medium">총 편성예산</th>
                <th className="px-4 py-3 text-center font-medium">집행</th>
                <th className="px-2 py-3 text-center font-medium">숨김</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((p) => {
                const total = p.years.reduce((s, y) => s + y.budgetCash, 0);
                const ledgerHref =
                  p.years.length === 1
                    ? `/projects/${p.id}/years/${p.years[0].id}/ledger`
                    : `/projects/${p.id}`;
                return (
                  <tr
                    key={p.id}
                    className="border-b border-slate-100 last:border-0 hover:bg-slate-50"
                  >
                    <td className="break-keep px-4 py-3 font-mono text-xs text-slate-600">
                      {p.code ?? "-"}
                    </td>
                    <td className="break-keep px-4 py-3">
                      <Link
                        href={`/projects/${p.id}`}
                        className="font-medium text-slate-900 hover:underline"
                      >
                        {p.name}
                      </Link>
                      {!p.active && (
                        <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] text-slate-500">
                          미사용
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                      {p.piName ?? "-"}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                      {p.status ?? "-"}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
                      {p.startDate || p.endDate
                        ? `${ymd(p.startDate)} ~ ${ymd(p.endDate)}`
                        : "-"}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-center text-slate-600">
                      {p.years.length}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-medium text-slate-800">
                      {won(total)}
                    </td>
                    <td className="px-4 py-3 text-center">
                      {p.years.length > 0 ? (
                        <Link
                          href={ledgerHref}
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700"
                        >
                          📒 집행 원장
                        </Link>
                      ) : (
                        <span className="text-xs text-slate-400">연차 없음</span>
                      )}
                    </td>
                    <td className="px-2 py-3 text-center">
                      <HideButton id={p.id} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="mt-4 space-y-3 md:hidden">
          {projects.map((p) => {
            const total = p.years.reduce((sum, year) => sum + year.budgetCash, 0);
            const ledgerHref = p.years.length === 1
              ? `/projects/${p.id}/years/${p.years[0].id}/ledger`
              : `/projects/${p.id}`;
            return (
              <article key={p.id} className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-keep font-mono text-xs text-slate-500">{p.code ?? "과제번호 미지정"}</p>
                    <Link href={`/projects/${p.id}`} className="mt-1 block break-keep text-sm font-semibold leading-6 text-slate-900 hover:underline">
                      {p.name}
                    </Link>
                  </div>
                  <span className={`shrink-0 rounded-full px-2 py-1 text-[11px] font-medium ${p.active ? "bg-green-50 text-green-700" : "bg-slate-100 text-slate-500"}`}>
                    {p.active ? p.status ?? "진행" : "미사용"}
                  </span>
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                  <div><dt className="text-slate-400">연구책임</dt><dd className="mt-0.5 text-slate-700">{p.piName ?? "-"}</dd></div>
                  <div><dt className="text-slate-400">연차</dt><dd className="mt-0.5 text-slate-700">{p.years.length}년차</dd></div>
                  <div className="col-span-2"><dt className="text-slate-400">연구기간</dt><dd className="mt-0.5 text-slate-700">{p.startDate || p.endDate ? `${ymd(p.startDate)} ~ ${ymd(p.endDate)}` : "-"}</dd></div>
                  <div className="col-span-2"><dt className="text-slate-400">총 편성예산</dt><dd className="mt-0.5 text-base font-bold text-slate-900">{won(total)}</dd></div>
                </dl>
                <div className="mt-4 flex gap-2">
                  {p.years.length > 0 ? (
                    <Link href={ledgerHref} className="flex flex-1 items-center justify-center rounded-lg bg-slate-900 px-3 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
                      📒 집행 원장 열기
                    </Link>
                  ) : (
                    <p className="flex-1 rounded-lg bg-slate-50 py-2.5 text-center text-xs text-slate-400">등록된 연차가 없습니다.</p>
                  )}
                  <HideButton id={p.id} label />
                </div>
              </article>
            );
          })}
        </div>
        </>
      )}

      {hidden.length > 0 && (
        <details className="mt-8 rounded-xl border border-slate-200 bg-white">
          <summary className="cursor-pointer select-none px-4 py-3 text-sm font-semibold text-slate-600">🙈 숨긴 과제 {hidden.length}건</summary>
          <ul className="divide-y divide-slate-100 border-t border-slate-200">
            {hidden.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <span className="mr-2 font-mono text-xs text-slate-400">{p.code ?? "-"}</span>
                  <Link href={`/projects/${p.id}`} className="break-keep text-slate-700 hover:underline">{p.name}</Link>
                  <span className="ml-2 text-xs text-slate-400">숨김 {ymd(p.hiddenAt)}</span>
                </div>
                <form action={setProjectHidden}>
                  <input type="hidden" name="id" value={p.id} />
                  <input type="hidden" name="hide" value="0" />
                  <button type="submit" className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100">다시 보이기</button>
                </form>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** 목록에서 바로 숨기기 — 데이터는 그대로, 아래 "숨긴 과제"에서 되돌린다 */
function HideButton({ id, label }: { id: string; label?: boolean }) {
  return (
    <form action={setProjectHidden}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="hide" value="1" />
      <button
        type="submit"
        title="안 쓰는 과제 숨기기 — 데이터는 그대로 두고 목록·대시보드·예산표·참여율·RCMS·모바일에서 뺍니다. 아래 '숨긴 과제'에서 되돌릴 수 있습니다"
        aria-label="과제 숨기기"
        className={`rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-100 ${label ? "h-full px-3 py-2.5 text-sm" : "px-2 py-1 text-xs"}`}
      >
        {label ? "🙈 숨기기" : "🙈"}
      </button>
    </form>
  );
}
