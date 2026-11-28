// ============================================================
// TRANSFER CODES
// ============================================================
//
// A one-time code that opens a student's progress on another device. It
// gives full access to their record, so:
//   - it is random (12 characters, about 59 bits) and lasts 10 minutes;
//   - only its hash is stored, and a new code replaces the student's old one;
//   - it is found and deleted in one database step, so it works only once
//     even if two devices enter it together.
//
// Codes are kept apart from the progress record, so making or using one
// never clashes with an answer being saved.
// ============================================================

const { createHash, randomInt } = require("node:crypto");
const { MongoClient } = require("mongodb");

// No 0/O or 1/I/L, so a code reads cleanly from one screen to another.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 12;
const LIFETIME_MS = 10 * 60 * 1000;

const memoryCodes = new Map();   // studentId -> { codeHash, expiresAt }

function useMemoryStore() {
  return process.env.MEMORY_STORE === "1";
}

let client;
let collectionPromise;

async function getCollection() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI must be configured to store student progress.");
  if (!collectionPromise) {
    collectionPromise = (async () => {
      client = new MongoClient(uri, { serverSelectionTimeoutMS: Number(process.env.MONGODB_TIMEOUT_MS) || 5000 });
      await client.connect();
      const collection = client.db(process.env.MONGODB_DB_NAME || "studytwin").collection("transfer_codes");
      // MongoDB tidies up expired codes. Expiry is also checked on every
      // use, so a failure to add these indexes is harmless.
      await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch(() => {});
      await collection.createIndex({ codeHash: 1 }).catch(() => {});
      return collection;
    })().catch((error) => {
      collectionPromise = undefined;
      throw error;
    });
  }
  return collectionPromise;
}

const hashCode = (code) => createHash("sha256").update(code).digest("hex");

// Spaces, dashes and lower case are fine. Null if it can't be a code.
function normalise(code) {
  if (typeof code !== "string" || code.length > 40) return null;
  const clean = code.toUpperCase().replace(/[\s-]/g, "");
  return clean.length === CODE_LENGTH && [...clean].every((c) => ALPHABET.includes(c)) ? clean : null;
}

// Makes the student's code, replacing any earlier one: "ABCD-EFGH-JKMN".
async function create(studentId, now = Date.now()) {
  const code = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  const record = { codeHash: hashCode(code), expiresAt: new Date(now + LIFETIME_MS) };
  if (useMemoryStore()) {
    memoryCodes.set(studentId, record);
  } else {
    await (await getCollection()).replaceOne({ _id: studentId }, record, { upsert: true });
  }
  return { code: code.match(/.{4}/g).join("-"), expiresAt: record.expiresAt.toISOString() };
}

// Uses up a code. Returns its student's id, or null if it is wrong,
// expired, replaced or already used.
async function consume(code, now = Date.now()) {
  const clean = normalise(code);
  if (!clean) return null;
  const codeHash = hashCode(clean);
  if (useMemoryStore()) {
    for (const [studentId, record] of memoryCodes) {
      if (record.codeHash !== codeHash) continue;
      memoryCodes.delete(studentId);
      return record.expiresAt.getTime() > now ? studentId : null;
    }
    return null;
  }
  const used = await (await getCollection()).findOneAndDelete({ codeHash, expiresAt: { $gt: new Date(now) } });
  return used ? used._id : null;
}

function clearMemoryCodes() {
  memoryCodes.clear();
}

module.exports = { create, consume, normalise, clearMemoryCodes, LIFETIME_MS };
