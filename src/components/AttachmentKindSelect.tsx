"use client";
// 올린 증빙의 종류 바꾸기 — 배지 자리의 드롭다운. 고르면 바로 저장되고 파일명이 규칙("연번-증빙종류-…")대로 다시 붙는다.
import { useState, useTransition } from "react";
import { EVIDENCE_CODES } from "@/lib/evidence";

type Props = {
  id: string;
  code: string | null;
  suggestedCodes: string[];
  action: (fd: FormData) => Promise<{ error?: string }>;
};

export default function AttachmentKindSelect({ id, code, suggestedCodes, action }: Props) {
  const [value, setValue] = useState(code ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const suggested = suggestedCodes.filter((c, i) => EVIDENCE_CODES[c] && suggestedCodes.indexOf(c) === i);
  const others = Object.keys(EVIDENCE_CODES).filter((c) => !suggested.includes(c));

  function change(next: string) {
    const prev = value;
    setValue(next);
    setError(null);
    start(async () => {
      const fd = new FormData();
      fd.set("id", id);
      fd.set("evidenceCode", next);
      const r = await action(fd);
      if (r.error) {
        setValue(prev);
        setError(r.error);
      }
    });
  }

  return (
    <span className="mr-1.5 inline-flex items-center gap-1">
      <select
        value={value}
        disabled={pending}
        onChange={(e) => change(e.target.value)}
        title="증빙 종류 바꾸기 — 파일 이름도 함께 바뀝니다"
        aria-label="증빙 종류"
        className={`max-w-[14rem] cursor-pointer rounded px-1 py-0.5 text-[11px] font-semibold outline-none ring-1 focus:ring-slate-900 disabled:opacity-60 ${
          value ? "bg-slate-100 text-slate-700 ring-slate-200 hover:bg-slate-200" : "bg-amber-50 text-amber-800 ring-amber-300"
        }`}
      >
        <option value="">종류 미지정</option>
        {suggested.length > 0 && (
          <optgroup label="이 세목의 요건">
            {suggested.map((c) => <option key={c} value={c}>{EVIDENCE_CODES[c]}</option>)}
          </optgroup>
        )}
        <optgroup label={suggested.length ? "기타" : "증빙 유형"}>
          {others.map((c) => <option key={c} value={c}>{EVIDENCE_CODES[c]}</option>)}
        </optgroup>
      </select>
      {pending && <span className="text-[10px] text-slate-400">저장 중…</span>}
      {error && <span className="text-[10px] text-red-600">{error}</span>}
    </span>
  );
}
