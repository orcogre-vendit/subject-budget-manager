import { test } from "node:test";
import assert from "node:assert/strict";
import { advanceStatus, isTxStatus } from "./txStatus";

test("상태는 앞으로만 진행", () => {
  assert.equal(advanceStatus("신청", "등록"), "등록");
  assert.equal(advanceStatus("신청", "완료"), "완료");
  assert.equal(advanceStatus("등록", "완료"), "완료");
  assert.equal(advanceStatus("완료", "등록"), "완료"); // 되돌리지 않음
  assert.equal(advanceStatus("등록", null), "등록"); // 임시저장
  assert.equal(advanceStatus("취소", "완료"), "취소");
});

test("허용 상태", () => {
  for (const s of ["신청", "등록", "완료", "취소"]) assert.ok(isTxStatus(s));
  assert.ok(!isTxStatus("보류"));
  assert.ok(!isTxStatus(""));
});
