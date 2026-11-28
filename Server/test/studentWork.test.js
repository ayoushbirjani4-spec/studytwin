// "See work": a teacher opens one student's working, with the wrong line marked.
const assert = require("node:assert/strict");
const test = require("node:test");

const classStore = require("../Services/classStore");
const studentStore = require("../Services/studentStore");
const attemptLogStore = require("../Services/attemptLogStore");
const demoClass = require("../Services/demoClass");
const studySessionService = require("../Services/studySessionService");
const mistakeReviewService = require("../Services/mistakeReviewService");
const { app } = require("../index");

// test/setup.js silences logAttempt; these tests read the log back, so this
// file (its own process) uses the real in-memory one.
attemptLogStore.logAttempt.mock?.restore();

function memory(t) {
  const previous = process.env.MEMORY_STORE;
  process.env.MEMORY_STORE = "1";
  const clear = () => {
    classStore.clearMemoryClasses();
    studentStore.clearMemoryRecords();
    attemptLogStore.clearMemoryAttempts();
  };
  clear();
  t.after(() => {
    clear();
    if (previous === undefined) delete process.env.MEMORY_STORE; else process.env.MEMORY_STORE = previous;
  });
}

async function server(t) {
  const s = app.listen(0);
  await new Promise((resolve) => s.once("listening", resolve));
  t.after(() => s.close());
  const base = `http://127.0.0.1:${s.address().port}`;
  return async (path, headers = {}) => {
    const res = await fetch(base + path, { headers });
    return { status: res.status, cache: res.headers.get("cache-control"), body: await res.json() };
  };
}

const ID = "st_work_aaaaaa111111";
const JOINED = "2026-11-20T09:00:00.000Z";
const at = (day, hour = 10) => new Date(Date.UTC(2026, 10, day, hour));
const log = (fields) => attemptLogStore.logAttempt({
  studentId: ID, concept: "distributive_property", difficulty: 1, studentAnswer: "11/2",
  work: "2(x + 3) = 14\n2x + 3 = 14\n2x = 11\nx = 11/2",
  misconceptionDetected: true, misconceptionType: "failed_to_distribute", ...fields
});
const right = { studentAnswer: "4", work: "2(x + 3) = 14\n2x + 6 = 14\n2x = 8\nx = 4", answerCorrect: true, demonstratedCorrect: true, misconceptionDetected: false, misconceptionType: null };

test("a teacher sees working since joining, with only the first wrong line marked", async (t) => {
  memory(t);
  const call = await server(t);
  const { code, teacherKey } = await classStore.create({ name: "Work class" });
  await studentStore.save({ studentId: ID, resetToken: "secret-token", classCode: code, displayName: "Ria", joinedClassAt: JOINED, concepts: {} });

  await log({ questionId: "dp_002", createdAt: at(19) });               // before joining
  await log({ questionId: "dp_001", createdAt: new Date(JOINED) });      // the moment they joined
  const res = await call(`/api/classes/${code}/students/111111/work`, { "X-Teacher-Key": teacherKey });

  assert.equal(res.status, 200);
  assert.equal(res.cache, "no-store");
  assert.equal(res.body.name, "Ria");
  assert.deepEqual(res.body.mistakes.map((m) => m.questionId), ["dp_001"]);
  const [item] = res.body.mistakes;
  assert.equal(item.mistake.label, "Failed to distribute");
  assert.equal(item.steps[item.firstErrorIndex].line, "2x + 3 = 14");
  assert.ok(item.steps.slice(item.firstErrorIndex + 1).every((step) => step.status === null), "no ticks after the mistake");
  assert.equal(item.fixedLater, false);

  const text = JSON.stringify(res.body);
  assert.ok(!text.includes(ID) && !text.includes("secret-token"), "no student id or token");
});

test("only that class's teacher can open it, and only for its own students", async (t) => {
  memory(t);
  const call = await server(t);
  const mine = await classStore.create({ name: "Mine" });
  const other = await classStore.create({ name: "Other" });
  const key = { "X-Teacher-Key": mine.teacherKey };
  await studentStore.save({ studentId: ID, resetToken: "a", classCode: mine.code, displayName: "Ria", joinedClassAt: JOINED, concepts: {} });
  await studentStore.save({ studentId: "st_work_bbbbbb222222", resetToken: "b", classCode: other.code, displayName: "Ben", joinedClassAt: JOINED, concepts: {} });
  const work = (id) => `/api/classes/${mine.code}/students/${id}/work`;

  assert.equal((await call(work("111111"))).status, 403);
  assert.equal((await call(work("111111"), { "X-Teacher-Key": other.teacherKey })).status, 403);
  assert.equal((await call(work("222222"), key)).status, 404, "another class's student");
  assert.equal((await call(work("11111"), key)).status, 404, "too short");

  // Two students whose ids end the same: refuse rather than guess.
  await studentStore.save({ studentId: "st_work_cccccc111111", resetToken: "c", classCode: mine.code, displayName: "Cal", joinedClassAt: JOINED, concepts: {} });
  assert.equal((await call(work("111111"), key)).status, 404);
  await studentStore.leaveClass("st_work_cccccc111111");
  assert.equal((await call(work("111111"), key)).status, 200);

  await studentStore.leaveClass(ID);
  assert.equal((await call(work("111111"), key)).status, 404, "they left the class");
});

test("both CSV downloads only include answers since each student joined", async (t) => {
  memory(t);
  const s = app.listen(0);
  await new Promise((resolve) => s.once("listening", resolve));
  t.after(() => s.close());
  const { code, teacherKey } = await classStore.create({ name: "CSV class" });
  const save = (studentId, displayName, joinedClassAt) =>
    studentStore.save({ studentId, resetToken: "x", classCode: code, displayName, joinedClassAt, concepts: {} });
  await save(ID, "Ria", JOINED);
  await save("st_work_bbbbbb222222", "Ben", at(22, 9).toISOString());
  await save("st_work_cccccc333333", "Cal", null);

  await log({ questionId: "dp_001", work: "RIA BEFORE", createdAt: new Date(Date.parse(JOINED) - 1) });
  await log({ questionId: "dp_001", work: "RIA ON JOINING", createdAt: new Date(JOINED) });
  await log({ questionId: "dp_001", work: "RIA AFTER", createdAt: at(21) });
  // After Ria joined but before Ben did: each student has their own date.
  await log({ studentId: "st_work_bbbbbb222222", questionId: "dp_002", work: "BEN BEFORE", createdAt: at(21) });
  await log({ studentId: "st_work_bbbbbb222222", questionId: "dp_002", work: "BEN AFTER", createdAt: at(23) });
  await log({ studentId: "st_work_cccccc333333", questionId: "dp_003", work: "CAL NO DATE", createdAt: at(23) });

  for (const query of ["", "?blind=1"]) {
    const res = await fetch(`http://127.0.0.1:${s.address().port}/api/classes/${code}/export.csv${query}`, { headers: { "X-Teacher-Key": teacherKey } });
    assert.equal(res.status, 200);
    const csv = await res.text();
    for (const shown of ["RIA ON JOINING", "RIA AFTER", "BEN AFTER"]) assert.ok(csv.includes(shown), `${query} ${shown}`);
    for (const hidden of ["RIA BEFORE", "BEN BEFORE", "CAL NO DATE"]) assert.ok(!csv.includes(hidden), `${query} ${hidden}`);
    assert.equal(csv.split("\r\n").length, 4, "a heading and three answers");
    assert.equal(csv.includes("misconceptionType"), query === "", "the labelling version still hides StudyTwin's labels");
  }
});

test("a question got right later is labelled; a newer mistake on it is not", async (t) => {
  memory(t);
  await log({ questionId: "dp_001", createdAt: at(21) });
  await log({ questionId: "dp_001", createdAt: at(22), ...right });
  await log({ questionId: "dp_002", createdAt: at(21), ...right });
  await log({ questionId: "dp_002", createdAt: at(22) });
  const items = await mistakeReviewService.listMistakes(ID);
  assert.deepEqual(Object.fromEntries(items.map((m) => [m.questionId, m.fixedLater])), { dp_001: true, dp_002: false });
});

test("no usable join date shows nothing, rather than everything", async (t) => {
  memory(t);
  await log({ questionId: "dp_001", createdAt: at(21) });
  for (const joinedClassAt of [undefined, null, "", "not a date"]) {
    assert.deepEqual(await mistakeReviewService.listMistakesSinceJoining({ studentId: ID, joinedClassAt }), []);
  }
});

test("a wrong line late in long working is still marked", async (t) => {
  memory(t);
  const lines = ["2(x + 3) = 14", ...Array(14).fill("2x + 6 = 14"), "2x + 3 = 14"];
  await log({ questionId: "dp_001", createdAt: at(21), work: lines.join("\n") });
  const [item] = await mistakeReviewService.listMistakes(ID);
  assert.equal(item.firstErrorIndex, 15);
  assert.equal(item.steps[15].line, "2x + 3 = 14");
});

test("changing name keeps the join date; moving class or rejoining sets a new one", async (t) => {
  memory(t);
  const join = (classCode, displayName) => studySessionService.joinClass({ studentId: ID, resetToken: "a", classCode, displayName });
  const joined = async () => (await studentStore.get(ID)).joinedClassAt;
  await studentStore.save({ studentId: ID, resetToken: "a", classCode: "ABC234", displayName: "Ria", joinedClassAt: JOINED, concepts: {} });

  await join("ABC234", "Ria K");
  assert.equal(await joined(), JOINED);
  await join("XYZ789", "Ria K");
  assert.notEqual(await joined(), JOINED, "a new class must not see the old class's work");

  await studentStore.save({ studentId: ID, resetToken: "a", classCode: "ABC234", displayName: "Ria", joinedClassAt: JOINED, concepts: {} });
  await join(null);
  assert.equal(await joined(), null);
  await join("ABC234", "Ria");
  assert.notEqual(await joined(), JOINED);
});

test("every sample student has working with a wrong line to show", async (t) => {
  memory(t);
  const { code } = await demoClass.createDemoClass();
  for (const student of await studentStore.listByClass(code)) {
    const items = await mistakeReviewService.listMistakesSinceJoining(student);
    assert.ok(items.some((m) => m.steps.length && m.firstErrorIndex !== null), student.displayName);
  }
});
