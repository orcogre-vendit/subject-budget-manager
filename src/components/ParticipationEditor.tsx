"use client";

// 참여율 계산 편집기 — 표에서 바로 고치고, 현금·현물 그룹별로 참여율을 자동 계산한다. 계산은 src/lib/participation.ts (정수 연산)
import { useMemo, useRef, useState } from "react";
import {
  FUND_LABEL,
  FULL_BP,
  extraOf,
  fmtRate,
  giveRemainder,
  monthlyPay,
  monthsBetween,
  parseRate,
  peakRateByResearcher,
  rowAmount,
  solveRates,
  type FundType,
  type PlanRow,
  type SolveMode,
} from "@/lib/participation";
import { applyCandidate, paretoRates, type Candidate, type ParetoResult } from "@/lib/participation-search";
import type { SaveResult } from "@/app/researchers/participation/actions";

type ParetoOk = Extract<ParetoResult, { ok: true }>;
const TAG_LABEL: Record<Candidate["tags"][number], string> = { "min-residual": "잔액 최소", "min-spread": "편차 최소", knee: "균형점" };

type Row = PlanRow & { role: string };
type Researcher = { id: string; name: string; title: string | null };

const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;
const digits = (s: string) => s.replace(/\D/g, "");
const toInt = (s: string) => (digits(s) ? Number(digits(s)) : 0);
const cell = "rounded-md border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-slate-900";

const UNITS = [
  { bp: 100, label: "1%" },
  { bp: 10, label: "0.1%" },
  { bp: 1, label: "0.01%" },
];

export default function ParticipationEditor({
  projectYearId,
  projectName,
  defaultStart,
  defaultEnd,
  ledgerCash,
  savedCashTarget,
  savedInKindTarget,
  researchers,
  initialRows,
  save,
}: {
  projectYearId: string;
  projectName: string;
  defaultStart: string;
  defaultEnd: string;
  ledgerCash: number;
  savedCashTarget: number | null;
  savedInKindTarget: number | null;
  researchers: Researcher[];
  initialRows: Row[];
  save: (input: {
    projectYearId: string;
    cashTarget: number | null;
    inKindTarget: number | null;
    rows: (Omit<Row, "key">)[];
  }) => Promise<SaveResult>;
}) {
  const seq = useRef(0);
  const newKey = () => `new-${seq.current++}`;
  const [rows, setRows] = useState<Row[]>(initialRows);
  const [cashTarget, setCashTarget] = useState(savedCashTarget === null ? "" : String(savedCashTarget));
  const [inKindTarget, setInKindTarget] = useState(savedInKindTarget === null ? "" : String(savedInKindTarget));
  const [unit, setUnit] = useState(100);
  const [mode, setMode] = useState<SolveMode>("uniform");
  const [rateText, setRateText] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  /** 그룹별 잔액을 넣어줄 줄 key */
  const [remainderTo, setRemainderTo] = useState<Partial<Record<FundType, string>>>({});
  /** 잔액 최소 계산의 후보(파레토 프론트 대표 해) — 그룹별, 고른 번호 */
  const [pareto, setPareto] = useState<Partial<Record<FundType, { res: ParetoOk; picked: number }>>>({});

  const targets: Record<FundType, number> = {
    CASH: cashTarget === "" ? ledgerCash : toInt(cashTarget),
    IN_KIND: toInt(inKindTarget),
  };
  const nameOf = useMemo(() => new Map(researchers.map((r) => [r.id, r.name])), [researchers]);

  const update = (key: string, patch: Partial<Row>) => {
    // 계상액에 영향을 주는 값을 바꾸면 끝전 맞춤은 풀린다
    const affects = "baseSalary" in patch || "rateBp" in patch || "startMonth" in patch || "endMonth" in patch;
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch, ...(affects ? { amountOverride: null } : {}) } : r)));
    setDirty(true);
  };
  const addRow = (fundType: FundType) => {
    setRows((prev) => [
      ...prev,
      { key: newKey(), researcherId: "", fundType, role: "", startMonth: defaultStart, endMonth: defaultEnd, baseSalary: 0, rateBp: 0, locked: false, amountOverride: null },
    ]);
    setDirty(true);
  };
  const removeRow = (key: string) => {
    setRows((prev) => prev.filter((r) => r.key !== key));
    setDirty(true);
  };
  /** 잔액 넣어주기 — 고른 사람의 계상액에 남은 금액을 더한다(연봉·참여율 그대로) */
  const giveRest = (fundType: FundType) => {
    const list = rows.filter((r) => r.fundType === fundType && r.researcherId);
    const key = remainderTo[fundType] && list.some((r) => r.key === remainderTo[fundType]) ? remainderTo[fundType]! : list[list.length - 1]?.key;
    if (!key) return setStatus({ ok: false, text: `${FUND_LABEL[fundType]}: 잔액을 넣어줄 사람을 고르세요.` });
    const res = giveRemainder(rows, fundType, targets[fundType], key);
    if (!res.ok) return setStatus({ ok: false, text: `${FUND_LABEL[fundType]}: ${res.reason}` });
    setRows(res.rows as Row[]);
    setDirty(true);
    const who = nameOf.get(rows.find((r) => r.key === key)?.researcherId ?? "") ?? "?";
    setStatus({
      ok: true,
      text: res.extra
        ? `${FUND_LABEL[fundType]}: 잔액 ${won(res.extra)}을 ${who} 계상액에 넣었습니다 (연봉·참여율 그대로, 🔒 고정) → 목표와 딱 맞음`
        : `${FUND_LABEL[fundType]}: 남은 잔액이 없습니다 — ${who} 계상액은 참여율 계산값 그대로입니다.`,
    });
  };
  const solve = (fundType: FundType) => {
    if (mode === "fill") {
      const res = paretoRates(rows, fundType, targets[fundType], unit, rowAmount);
      if (!res.ok) {
        setStatus({ ok: false, text: `${FUND_LABEL[fundType]}: ${res.reason}` });
        setPareto((p) => ({ ...p, [fundType]: undefined }));
        return;
      }
      // 기본은 잔액 최소 해를 바로 적용하고, 다른 후보를 고를 수 있게 목록을 띄운다
      setRows((prev) => applyCandidate(prev, res.picks[0]));
      setPareto((p) => ({ ...p, [fundType]: { res, picked: 0 } }));
      setStatus(null);
    } else {
      setRows((prev) => solveRates(prev, fundType, targets[fundType], unit, mode) as Row[]);
      setPareto((p) => ({ ...p, [fundType]: undefined }));
    }
    setRateText({});
    setDirty(true);
  };
  const pick = (fundType: FundType, i: number) => {
    const cur = pareto[fundType];
    if (!cur) return;
    setRows((prev) => applyCandidate(prev, cur.res.picks[i]));
    setPareto((p) => ({ ...p, [fundType]: { ...cur, picked: i } }));
    setRateText({});
    setDirty(true);
  };

  const groups: FundType[] = ["CASH", "IN_KIND"];
  const sumOf = (f: FundType) => rows.filter((r) => r.fundType === f).reduce((s, r) => s + rowAmount(r), 0);
  const perPerson = peakRateByResearcher(rows.filter((r) => r.researcherId));

  const onSave = async () => {
    setSaving(true);
    setStatus(null);
    const res = await save({
      projectYearId,
      cashTarget: cashTarget === "" ? null : toInt(cashTarget),
      inKindTarget: inKindTarget === "" ? null : toInt(inKindTarget),
      rows: rows.map((r) => ({
        researcherId: r.researcherId,
        fundType: r.fundType,
        role: r.role,
        startMonth: r.startMonth,
        endMonth: r.endMonth,
        baseSalary: r.baseSalary,
        rateBp: r.rateBp,
        locked: r.locked,
        amountOverride: r.amountOverride ?? null,
      })),
    });
    setSaving(false);
    if (res.ok) {
      setDirty(false);
      setStatus({ ok: true, text: "저장했습니다." });
    } else setStatus({ ok: false, text: res.error });
  };

  /** 엑셀·한글 표에 붙여넣기용 (탭 구분) */
  const copyTable = async () => {
    const head = ["구분", "성명", "역할", "참여시작", "참여종료", "개월", "기준연봉", "참여율(%)", "월 인건비(참고)", "계상액"];
    const lines = rows.map((r) =>
      [FUND_LABEL[r.fundType], nameOf.get(r.researcherId) ?? "", r.role, r.startMonth, r.endMonth, monthsBetween(r.startMonth, r.endMonth), r.baseSalary, fmtRate(r.rateBp), monthlyPay(r.baseSalary, r.rateBp), rowAmount(r)].join("\t"),
    );
    try {
      await navigator.clipboard.writeText([head.join("\t"), ...lines].join("\n"));
      setStatus({ ok: true, text: "표를 복사했습니다. 엑셀에 붙여넣으세요." });
    } catch {
      setStatus({ ok: false, text: "복사하지 못했습니다." });
    }
  };

  return (
    <div className="mt-5 space-y-5">
      {/* 목표 + 계산 옵션 */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">현금 인건비 목표</p>
          <input
            inputMode="numeric"
            value={cashTarget === "" ? "" : toInt(cashTarget).toLocaleString("ko-KR")}
            placeholder={ledgerCash.toLocaleString("ko-KR")}
            onChange={(e) => { setCashTarget(digits(e.target.value)); setDirty(true); }}
            className={`${cell} mt-1 w-full text-base`}
          />
          <p className="mt-1 text-[11px] text-slate-400">
            비우면 예산표의 내부인건비(현금) 현재 편성 {won(ledgerCash)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">현물 인건비 목표</p>
          <input
            inputMode="numeric"
            value={inKindTarget === "" ? "" : toInt(inKindTarget).toLocaleString("ko-KR")}
            placeholder="협약서의 내부인건비(현물)"
            onChange={(e) => { setInKindTarget(digits(e.target.value)); setDirty(true); }}
            className={`${cell} mt-1 w-full text-base`}
          />
          <p className="mt-1 text-[11px] text-slate-400">현물은 장부에 없어 직접 입력합니다.</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">자동 계산 방식</p>
          <div className="mt-1 grid grid-cols-1 gap-2 text-sm">
            <select value={unit} onChange={(e) => setUnit(Number(e.target.value))} className={`${cell} w-full`}>
              {UNITS.map((u) => <option key={u.bp} value={u.bp}>참여율 {u.label} 단위</option>)}
            </select>
            <select value={mode} onChange={(e) => setMode(e.target.value as SolveMode)} className={`${cell} w-full`}>
              <option value="uniform">모두 같은 참여율</option>
              <option value="fill">잔액 최소 (사람마다 다를 수 있음)</option>
            </select>
          </div>
          <p className="mt-1 text-[11px] text-slate-400">🔒 고정한 줄은 그대로 두고 나머지만 맞춥니다.</p>
          <p className="mt-1 text-[11px] text-slate-400">기준연봉은 이 과제·연차 계산에만 저장됩니다. 과제마다 달라도 됩니다.</p>
        </div>
      </div>

      {groups.map((g) => {
        const list = rows.filter((r) => r.fundType === g);
        const sum = sumOf(g);
        const left = targets[g] - sum;
        return (
          <section key={g} className="rounded-xl border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
              <h2 className="text-base font-bold text-slate-900">
                {FUND_LABEL[g]} 인건비
                <span className="ml-2 text-sm font-normal text-slate-500">목표 {won(targets[g])}</span>
              </h2>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => addRow(g)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100">
                  + 연구원 추가
                </button>
                <button
                  type="button"
                  onClick={() => solve(g)}
                  disabled={!list.length || targets[g] <= 0}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-40"
                >
                  🧮 {FUND_LABEL[g]} 참여율 자동 계산
                </button>
                <span className="inline-flex items-stretch overflow-hidden rounded-lg border border-emerald-600">
                  <select
                    value={remainderTo[g] && list.some((r) => r.key === remainderTo[g]) ? remainderTo[g] : list[list.length - 1]?.key ?? ""}
                    onChange={(e) => setRemainderTo((p) => ({ ...p, [g]: e.target.value }))}
                    title="남는 잔액을 받을 사람"
                    className="bg-white px-2 text-sm text-slate-700 outline-none"
                  >
                    {list.filter((r) => r.researcherId).map((r) => (
                      <option key={r.key} value={r.key}>{nameOf.get(r.researcherId) ?? "?"}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => giveRest(g)}
                    disabled={!list.some((r) => r.researcherId) || targets[g] <= 0}
                    title="목표와 합계의 차이(잔액)를 고른 사람의 계상액에 그대로 더합니다. 기준연봉·참여율은 바꾸지 않습니다."
                    className="bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                  >
                    💰 잔액 넣어주기
                  </button>
                </span>
              </div>
            </div>
            {pareto[g] && (() => {
              const { res, picked } = pareto[g]!;
              return (
                <div className="border-b border-slate-200 bg-indigo-50/50 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-indigo-900">
                      잔액 최소 후보 {res.picks.length}개 <span className="font-normal text-indigo-700">— 잔액과 참여율 편차는 서로 맞바꿔집니다. 하나를 고르면 바로 적용됩니다.</span>
                    </p>
                    <button type="button" onClick={() => setPareto((p) => ({ ...p, [g]: undefined }))} className="text-xs text-slate-500 hover:underline">닫기</button>
                  </div>
                  <ul className="mt-2 space-y-1.5">
                    {res.picks.map((c, i) => (
                      <li key={i}>
                        <label className={`flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-sm ${i === picked ? "border-indigo-400 bg-white ring-1 ring-indigo-300" : "border-slate-200 bg-white/70 hover:bg-white"}`}>
                          <input type="radio" name={`pareto-${g}`} checked={i === picked} onChange={() => pick(g, i)} />
                          <span className="w-28 font-semibold tabular-nums text-slate-900">잔액 {won(c.residual)}</span>
                          <span className="w-28 tabular-nums text-slate-600">편차 {fmtRate(c.spread)}%p</span>
                          {c.tags.map((t) => (
                            <span key={t} className="rounded bg-indigo-100 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700">{TAG_LABEL[t]}</span>
                          ))}
                          <span className="basis-full text-xs text-slate-600 md:basis-auto">
                            {rows
                              .filter((r) => r.key in c.rates)
                              .map((r) => `${nameOf.get(r.researcherId) ?? "?"} ${fmtRate(c.rates[r.key])}%`)
                              .join(" · ")}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  {res.minResidual > 0 && (
                    <p className="mt-2 text-xs text-amber-800">
                      이 조건에서 가능한 최소 잔액입니다 ({won(res.minResidual)}). 🔒 고정한 줄의 계상액이나 연봉·개월 조합 때문에 원 단위까지 딱 떨어지는 참여율이 없습니다. 0원이 꼭 필요하면 &ldquo;💰 잔액 넣어주기&rdquo;로 남은 금액을 한 사람 계상액에 넣으세요.
                    </p>
                  )}
                  {(res.timedOut || res.pinned > 0) && (
                    <p className="mt-1 text-[11px] text-slate-500">
                      {res.pinned > 0 ? `사람이 많아 ${res.pinned}명은 균등 참여율에 두고 나머지만 탐색했습니다. ` : ""}
                      {res.timedOut ? "계산 시간 상한에 걸려 찾은 범위 안의 최선입니다." : ""}
                    </p>
                  )}
                </div>
              );
            })()}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1100px] text-sm [&_th]:whitespace-nowrap">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs text-slate-500">
                    <th className="px-3 py-2 font-medium">연구원</th>
                    <th className="px-3 py-2 font-medium">역할</th>
                    <th className="px-3 py-2 font-medium">참여기간</th>
                    <th className="px-3 py-2 text-right font-medium">개월</th>
                    <th className="px-3 py-2 text-right font-medium" title="연봉은 이 과제·연차 계산에만 저장됩니다. 같은 연구원이라도 과제마다 다르게 넣을 수 있고, 연구원 명단에는 저장되지 않습니다.">
                      기준연봉 <span className="font-normal text-slate-400">(이 과제 기준)</span>
                    </th>
                    <th className="px-3 py-2 text-right font-medium">참여율(%)</th>
                    <th className="px-3 py-2 text-right font-medium" title="기준연봉 × 참여율 ÷ 12 (참고용 — 계상액은 연봉 × 참여율 × 개월 ÷ 12 로 한 번에 계산)">월 인건비(참고)</th>
                    <th className="px-3 py-2 text-right font-medium">계상액</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {list.length === 0 && (
                    <tr>
                      <td colSpan={9} className="px-3 py-6 text-center text-sm text-slate-400">
                        &quot;+ 연구원 추가&quot; 로 {FUND_LABEL[g]} 참여 연구원을 넣으세요.
                      </td>
                    </tr>
                  )}
                  {list.map((r) => {
                    const months = monthsBetween(r.startMonth, r.endMonth);
                    const pk = perPerson.get(r.researcherId);
                    const over = (pk?.peak ?? 0) > FULL_BP;
                    const extra = extraOf(r);
                    return (
                      <tr key={r.key} className="border-b border-slate-100 last:border-0">
                        <td className="px-3 py-2">
                          <select value={r.researcherId} onChange={(e) => update(r.key, { researcherId: e.target.value })} className={`${cell} w-36 ${r.researcherId ? "" : "border-amber-400 bg-amber-50"}`}>
                            <option value="">선택</option>
                            {researchers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                          </select>
                        </td>
                        <td className="px-3 py-2">
                          <input value={r.role} onChange={(e) => update(r.key, { role: e.target.value })} placeholder="참여연구원" className={`${cell} w-28`} />
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <input type="month" value={r.startMonth} onChange={(e) => update(r.key, { startMonth: e.target.value })} className={`${cell} w-36`} />
                          <span className="mx-1 text-slate-400">~</span>
                          <input type="month" value={r.endMonth} onChange={(e) => update(r.key, { endMonth: e.target.value })} className={`${cell} w-36`} />
                        </td>
                        <td className={`whitespace-nowrap px-3 py-2 text-right ${months ? "text-slate-700" : "font-semibold text-red-600"}`}>{months || "기간 오류"}</td>
                        <td className="px-3 py-2 text-right">
                          <input
                            inputMode="numeric"
                            value={r.baseSalary ? r.baseSalary.toLocaleString("ko-KR") : ""}
                            placeholder="0"
                            onChange={(e) => update(r.key, { baseSalary: toInt(e.target.value) })}
                            className={`${cell} w-36 text-right`}
                          />
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right">
                          <input
                            inputMode="decimal"
                            value={rateText[r.key] ?? fmtRate(r.rateBp)}
                            onChange={(e) => {
                              const t = e.target.value;
                              setRateText((p) => ({ ...p, [r.key]: t }));
                              const bp = parseRate(t);
                              if (bp !== null) update(r.key, { rateBp: bp });
                            }}
                            onBlur={() => setRateText((p) => { const n = { ...p }; delete n[r.key]; return n; })}
                            className={`${cell} w-20 text-right ${over ? "border-red-400 bg-red-50 text-red-700" : ""} ${rateText[r.key] !== undefined && parseRate(rateText[r.key]) === null ? "border-red-400" : ""}`}
                          />
                          <button
                            type="button"
                            onClick={() => update(r.key, { locked: !r.locked })}
                            title={r.locked ? "고정됨 — 자동 계산에서 제외" : "고정하지 않음 — 자동 계산 대상"}
                            className={`ml-1 rounded-md px-1.5 py-1 text-sm ${r.locked ? "bg-slate-900 text-white" : "text-slate-300 hover:text-slate-600"}`}
                          >
                            🔒
                          </button>
                          {over && <p className="mt-0.5 text-[10px] font-semibold text-red-600">{pk?.month} 참여율 {fmtRate(pk?.peak ?? 0)}% (같은 달 100% 초과)</p>}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right text-slate-600">{monthlyPay(r.baseSalary, r.rateBp).toLocaleString("ko-KR")}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-semibold text-slate-900">
                          {rowAmount(r).toLocaleString("ko-KR")}
                          {extra !== 0 && (
                            <span className="block text-[10px] font-semibold text-emerald-700" title="잔액 넣어주기로 더한 금액. 연봉·참여율·기간을 고치면 지워집니다">
                              잔액 {extra > 0 ? "+" : ""}{extra.toLocaleString("ko-KR")}원
                              <button type="button" onClick={() => update(r.key, { amountOverride: null })} className="ml-1 text-slate-400 hover:text-red-600" aria-label="넣어준 잔액 빼기">✕</button>
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right">
                          <button type="button" onClick={() => removeRow(r.key)} className="text-xs font-medium text-red-600 hover:underline">삭제</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-50 font-semibold">
                    <td colSpan={7} className="px-3 py-2.5 text-right text-slate-600">계상 합계</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right text-slate-900">{sum.toLocaleString("ko-KR")}</td>
                    <td />
                  </tr>
                  <tr className="bg-slate-50">
                    <td colSpan={7} className="px-3 py-2 text-right text-xs text-slate-500">목표 − 합계</td>
                    <td className={`whitespace-nowrap px-3 py-2 text-right text-sm font-semibold ${left < 0 ? "text-red-600" : left === 0 ? "text-green-700" : "text-amber-700"}`}>
                      {left === 0 ? "딱 맞음" : left < 0 ? `${(-left).toLocaleString("ko-KR")} 초과` : `${left.toLocaleString("ko-KR")} 남음`}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        );
      })}

      {/* 사람별 합계 */}
      {perPerson.size > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="text-base font-bold text-slate-900">연구원별 참여율 합계</h2>
          <ul className="mt-2 flex flex-wrap gap-2">
            {[...perPerson.entries()].map(([id, pk]) => {
              const cashBp = rows.filter((r) => r.researcherId === id && r.fundType === "CASH").reduce((s, r) => s + r.rateBp, 0);
              const kindBp = pk.total - cashBp;
              return (
                <li key={id} className={`rounded-lg border px-3 py-2 text-sm ${pk.peak > FULL_BP ? "border-red-300 bg-red-50 text-red-700" : "border-slate-200 bg-slate-50 text-slate-700"}`}>
                  <b>{nameOf.get(id) ?? "?"}</b> 월 최대 {fmtRate(pk.peak)}%
                  <span className="ml-1 text-xs text-slate-500">
                    (현금 {fmtRate(cashBp)} · 현물 {fmtRate(kindBp)}{pk.total !== pk.peak ? ` — 기간이 안 겹쳐 합 ${fmtRate(pk.total)}%여도 됨` : ""})
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-[11px] text-slate-400">
            100% 제한은 같은 달에 겹치는 참여끼리만 봅니다 (현금·현물 기간이 안 겹치면 합이 100%를 넘어도 됨). 이 과제 연차 안의 값이며, 다른 과제 참여분은 따로 확인하세요.
          </p>
        </section>
      )}

      <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-3 border-t border-slate-200 bg-slate-50/95 px-1 py-3 backdrop-blur">
        <button type="button" onClick={onSave} disabled={saving} className="rounded-lg bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
          {saving ? "저장 중…" : "저장"}
        </button>
        <button type="button" onClick={copyTable} disabled={!rows.length} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40">
          📋 표 복사 (엑셀용)
        </button>
        {dirty && !saving && <span className="text-xs text-amber-700">저장하지 않은 변경이 있습니다.</span>}
        {status && <span className={`text-sm ${status.ok ? "text-green-700" : "text-red-600"}`}>{status.text}</span>}
        <span className="ml-auto hidden text-xs text-slate-400 md:inline">{projectName}</span>
      </div>
    </div>
  );
}
