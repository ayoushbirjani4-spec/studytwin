// Moving a student's progress to another device with a one-time code.
const assert = require("node:assert/strict");
const test = require("node:test");
const { MongoClient } = require("mongodb");

const studentStore = require("../Services/studentStore");
const transferCodeStore = require("../Services/transferCodeStore");
const { app } = require("../index");

function setEnv(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
}

function memory(t) {
  setEnv(t, { MEMORY_STORE: "1" });
  const clear = () => { studentStore.clearMemoryRecords(); transferCodeStore.clearMemoryCodes(); };
  clear();
  t.after(clear);
}

async function server(t) {
  const s = app.listen(0);
  await new Promise((resolve) => s.once("listening", resolve));
  t.after(() => s.close());
  const base = `http://127.0.0.1:${s.address().port}`;
  return async (method, path, body, token) => {
    const res = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { "X-Student-Token": token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: res.status, cache: res.headers.get("cache-control"), body: await res.json() };
  };
}

const ID = "st_move_111111";
const PATH = `/api/students/${ID}/transfer-code`;
const saveStudent = () => studentStore.save({
  studentId: ID, resetToken: "mine", classCode: "ABC234", displayName: "Ria",
  concepts: { quadratics: { attempts: 4, correct: 3 } }
});

test("a code opens the same progress and class on another device, once", async (t) => {
  memory(t);
  const call = await server(t);
  await saveStudent();

  const made = await call("POST", PATH, undefined, "mine");
  assert.equal(made.status, 200);
  assert.equal(made.cache, "no-store");
  assert.match(made.body.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

  // Typed in lower case with spaces, by a device that has its own token.
  const typed = ` ${made.body.code.toLowerCase().replaceAll("-", " ")} `;
  const moved = await call("POST", "/api/transfer", { code: typed }, "new-device");
  assert.equal(moved.status, 200);
  assert.equal(moved.cache, "no-store");
  assert.deepEqual([moved.body.studentId, moved.body.studentToken], [ID, "mine"]);

  const profile = await call("GET", `/api/students/${ID}`, undefined, moved.body.studentToken);
  assert.equal(profile.status, 200);
  assert.equal(profile.body.profile.classMembership.displayName, "Ria");
  assert.equal((await call("POST", "/api/transfer", { code: made.body.code })).status, 404, "works only once");
});

test("two devices entering a code together: only one gets in", async (t) => {
  memory(t);
  const call = await server(t);
  await saveStudent();
  const { code } = (await call("POST", PATH, undefined, "mine")).body;
  const results = await Promise.all([1, 2, 3].map(() => call("POST", "/api/transfer", { code })));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 404, 404]);
});

test("only the student can make a code, and only for a saved record", async (t) => {
  memory(t);
  const call = await server(t);
  assert.equal((await call("POST", PATH, undefined, "mine")).status, 404, "nothing saved yet");
  await saveStudent();
  assert.equal((await call("POST", PATH, undefined, "someone-else")).status, 403);
  assert.equal((await call("POST", PATH)).status, 403);

  // An old record with no token can't be claimed.
  await studentStore.save({ studentId: "st_legacy_222222", concepts: {} });
  assert.equal((await call("POST", "/api/students/st_legacy_222222/transfer-code", undefined, "any")).status, 403);
});

test("replaced, expired, malformed and reset codes are refused", async (t) => {
  memory(t);
  const call = await server(t);
  await saveStudent();

  const first = (await call("POST", PATH, undefined, "mine")).body.code;
  const second = (await call("POST", PATH, undefined, "mine")).body.code;
  assert.equal((await call("POST", "/api/transfer", { code: first })).status, 404, "a new code replaces the old one");
  assert.equal((await call("POST", "/api/transfer", { code: second })).status, 200, "and trying the old one doesn't use up the new one");

  const now = Date.now();
  const expired = await transferCodeStore.create(ID, now);
  assert.equal(await transferCodeStore.consume(expired.code, now + transferCodeStore.LIFETIME_MS), null);

  for (const code of [undefined, null, "", "ABCD", 123, { $ne: null }, ["ABCD-EFGH-JKMN"], "A".repeat(5000)]) {
    assert.equal((await call("POST", "/api/transfer", { code })).status, 404);
  }

  const beforeReset = (await call("POST", PATH, undefined, "mine")).body.code;
  await studentStore.remove(ID);
  assert.equal((await call("POST", "/api/transfer", { code: beforeReset })).status, 404);
});

test("MongoDB keeps only a hash, and finds and deletes a code in one step", async (t) => {
  setEnv(t, { MEMORY_STORE: "0", MONGODB_URI: "mongodb://127.0.0.1:1" });
  const calls = [];
  let saved = null;
  const collection = {
    createIndex: async (...args) => { calls.push(["index", ...args]); },
    replaceOne: async (filter, record, options) => {
      calls.push(["replace", filter, options]);
      saved = { ...filter, ...record };
    },
    findOneAndDelete: async (filter) => {
      calls.push(["take", filter]);
      if (!saved || saved.codeHash !== filter.codeHash || !(saved.expiresAt > filter.expiresAt.$gt)) return null;
      const taken = saved;
      saved = null;
      return taken;
    }
  };
  t.mock.method(MongoClient.prototype, "connect", async function connect() { return this; });
  t.mock.method(MongoClient.prototype, "db", () => ({ collection: () => collection }));

  const now = Date.now();
  const { code } = await transferCodeStore.create(ID, now);
  assert.deepEqual(calls.find((c) => c[0] === "replace"), ["replace", { _id: ID }, { upsert: true }], "one code per student");
  assert.ok(calls.some((c) => c[0] === "index" && c[2]?.expireAfterSeconds === 0), "expired codes are tidied up");
  assert.ok(saved.expiresAt instanceof Date, "MongoDB can only expire real dates");
  const stored = JSON.stringify(saved);
  assert.ok(!stored.includes(code) && !stored.includes(code.replaceAll("-", "")), "the code itself isn't stored");

  assert.equal(await transferCodeStore.consume(code, now + transferCodeStore.LIFETIME_MS), null, "expired");
  assert.equal(await transferCodeStore.consume(code, now + 1000), ID);
  assert.equal(await transferCodeStore.consume(code, now + 1000), null, "already used");
});
