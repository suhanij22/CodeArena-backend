const Problem = require("../models/problem");
const Submission = require("../models/submission");
const { judgeCode } = require("../utils/judgeClient");

// language strings your frontend sends -> names the mini judge knows.
// Adjust the left side to match what your frontend really sends.
const JUDGE_LANGUAGES = {
  "c++": "cpp",
  cpp: "cpp",
  javascript: "javascript",
  js: "javascript",
  python: "python",
};
const toJudgeLanguage = (l) => JUDGE_LANGUAGES[String(l).toLowerCase()];

// shape of the old Judge0 status ids, so the frontend keeps working
const STATUS_ID = {
  "Accepted": 3,
  "Wrong Answer": 4,
  "Time Limit Exceeded": 5,
  "Compile Error": 6,
  "Runtime Error": 11,
  "Memory Limit Exceeded": 12,
};

const toTestShape = (verdict, tc, c) => ({
  status_id: STATUS_ID[verdict],
  status: { id: STATUS_ID[verdict], description: verdict },
  stdin: tc.input,
  expected_output: tc.output,
  stdout: c ? c.stdout : null,
  stderr: c ? c.stderr : null,
  compile_output: verdict === "Compile Error" && c ? c.stderr : null,
  time: c ? (c.timeMs / 1000).toFixed(3) : null,
  memory: 0,
});

const sendJudgeError = (res, err) => {
  if (err.retryAfter) res.setHeader("Retry-After", err.retryAfter);
  const status = [429, 503, 504].includes(err.status) ? err.status : 502;
  const message = err.status ? err.message : "judge unavailable";
  return res.status(status).json({ error: message });
};

const submitCode = async (req, res) => {
  let submittedResult = null;
  try {
    const userId = req.result._id;
    const problemId = req.params.id;
    const { code, language } = req.body;

    if (!userId || !code || !problemId || !language)
      return res.status(400).send("some field missing");

    const judgeLanguage = toJudgeLanguage(language);
    if (!judgeLanguage) return res.status(400).send("unsupported language");

    const problem = await Problem.findById(problemId);
    if (!problem) return res.status(404).send("problem not found");

    submittedResult = await Submission.create({
      userId,
      problemId,
      code,
      language,
      status: "pending",
      testCasesTotal: problem.hiddenTestCases.length,
    });

    const result = await judgeCode(
      {
        userId,
        language: judgeLanguage,
        code,
        mode: "submit",
        testCases: problem.hiddenTestCases.map((t) => ({
          input: t.input,
          expected: t.output,
        })),
        timeLimitMs: 3000,
        memoryMb: 128,
      },
      { timeoutMs: 120000 }
    );

    const accepted = result.verdict === "Accepted";
    let status = "accepted";
    if (!accepted) status = result.verdict === "Wrong Answer" ? "wrong answer" : "wrong";

    submittedResult.status = status;
    submittedResult.testCasesPassed = result.passed;
    submittedResult.errorMessage = accepted
      ? null
      : result.verdict + (result.stderr ? ": " + result.stderr : "");
    submittedResult.runtime = result.maxTimeMs / 1000; // seconds, like Judge0
    submittedResult.memory = 0; // the mini judge does not measure memory yet
    await submittedResult.save();

    // only mark as solved when ACCEPTED (the old code did it for every submission)
    if (accepted && !req.result.problemSolved.includes(problemId)) {
      req.result.problemSolved.push(problemId);
      await req.result.save();
    }

    res.status(201).json({
      accepted,
      verdict: result.verdict,
      totalTestCases: submittedResult.testCasesTotal,
      passedTestCases: result.passed,
      runtime: submittedResult.runtime,
      memory: submittedResult.memory,
      errorMessage: submittedResult.errorMessage,
    });
  } catch (err) {
    console.error("submit error:", err);
    // don't leave a submission stuck on "pending" if the judge itself failed
    if (submittedResult) {
      await Submission.findByIdAndDelete(submittedResult._id).catch(() => {});
    }
    return sendJudgeError(res, err);
  }
};

const runCode = async (req, res) => {
  try {
    const userId = req.result._id;
    const problemId = req.params.id;
    const { code, language } = req.body;

    if (!userId || !code || !problemId || !language)
      return res.status(400).send("some field missing");

    const judgeLanguage = toJudgeLanguage(language);
    if (!judgeLanguage) return res.status(400).send("unsupported language");

    const problem = await Problem.findById(problemId);
    if (!problem) return res.status(404).send("problem not found");

    const tests = problem.visibleTestCases;
    const result = await judgeCode(
      {
        userId,
        language: judgeLanguage,
        code,
        mode: "run",
        testCases: tests.map((t) => ({ input: t.input, expected: t.output })),
        timeLimitMs: 3000,
        memoryMb: 128,
      },
      { timeoutMs: 60000 }
    );

    // a compile error has no per-test output: show it on every test
    if (result.verdict === "Compile Error") {
      const c = { stdout: "", stderr: result.stderr, timeMs: 0 };
      return res.status(201).send(tests.map((tc) => toTestShape("Compile Error", tc, c)));
    }

    res.status(201).send(tests.map((tc, i) => toTestShape(result.cases[i].verdict, tc, result.cases[i])));
  } catch (err) {
    console.error("run error:", err);
    return sendJudgeError(res, err);
  }
};

module.exports = { submitCode, runCode };