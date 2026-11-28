// ============================================================
// MY MISTAKES
// ============================================================
//
// A student's own wrong answers, newest first, to look back over: the
// question, their working with the first wrong line marked, and the
// mistake's name. Each can be tried again (the question link, ?q=<id>).
//
// Built from the attempt log, which already keeps the question id, the
// working and the answer. The wrong line is found again by the same
// step checker the student saw live. The right answer is not sent: the
// point is to try again.
//
// Teachers see the same for a student in their class, but only work from
// when the student joined it (listMistakesSinceJoining).
// ============================================================

const attemptLogStore = require("./attemptLogStore");
const studentStore = require("./studentStore");
const questionService = require("./questionService");
const misconceptionService = require("./misconceptionService");
const studySessionService = require("./studySessionService");

const MAX_ITEMS = 30;
const SCAN = 400;          // answers looked through
const MAX_LINES = 30;      // as many as the step checker reads, so the wrong line always shows

// The teacher's view: only work from when the student joined this class.
// Without a usable join date nothing is shown, rather than everything.
async function listMistakesSinceJoining(student) {
    const since = studentStore.joinedClassTime(student);
    return since === null ? [] : listMistakes(student.studentId, { since });
}

async function listMistakes(studentId, { since = null } = {}) {
    const rows = (await attemptLogStore.listAttempts({ studentId, limit: SCAN }))
        .filter((row) => row && row.createdAt && (since === null || new Date(row.createdAt).getTime() >= since))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    const seen = new Set();
    const fixed = new Set();   // questions got right since (rows are newest first)
    const items = [];
    for (const row of rows) {
        if (items.length >= MAX_ITEMS) break;
        if (row.demonstratedCorrect) {
            fixed.add(row.questionId);
            continue;
        }
        // The latest wrong try at each question only.
        if (seen.has(row.questionId)) continue;
        seen.add(row.questionId);

        const question = questionService.findQuestionById(row.questionId);
        if (!question) continue;   // e.g. a teacher's question since removed

        let steps = [];
        let firstErrorIndex = null;
        try {
            const check = row.work ? misconceptionService.checkSteps({ questionId: row.questionId, work: row.work }) : null;
            firstErrorIndex = check?.firstErrorIndex ?? null;
            // Lines after the first mistake are only right or wrong compared
            // with it, so a tick there would mislead.
            steps = (check?.steps || []).slice(0, MAX_LINES).map((step, index) => ({
                line: step.line,
                status: firstErrorIndex !== null && index > firstErrorIndex ? null : step.status
            }));
        } catch {
            // Working that can't be re-checked is still shown as written.
            steps = String(row.work).split("\n").filter(Boolean).slice(0, MAX_LINES).map((line) => ({ line, status: null }));
        }

        const type = row.misconceptionDetected ? row.misconceptionType : null;
        items.push({
            questionId: row.questionId,
            question: question.question,
            concept: question.concept,
            createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
            studentAnswer: row.studentAnswer || "",
            answerCorrect: Boolean(row.answerCorrect),
            fixedLater: fixed.has(row.questionId),
            steps,
            firstErrorIndex: firstErrorIndex !== null && firstErrorIndex < steps.length ? firstErrorIndex : null,
            mistake: type ? { type, label: studySessionService.labelMisconception(type) } : null
        });
    }
    return items;
}

module.exports = { listMistakes, listMistakesSinceJoining, MAX_ITEMS };
