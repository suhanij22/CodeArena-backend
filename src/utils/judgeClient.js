const JUDGE_URL = process.env.JUDGE_URL || "http://localhost:3000";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const headers = (userId) => ({
  "Content-Type": "application/json",
  "x-api-key": process.env.JUDGE_API_KEY,
  "x-user-id": String(userId),
});

async function readJson(res) {
  try { return await res.json(); } catch { return {}; }
}

function judgeError(res, data) {
  const err = new Error(data.error || "judge error");
  err.status = res.status;
  err.retryAfter = res.headers.get("retry-after");
  return err;
}

async function submitToJudge({ userId, language, code, testCases, timeLimitMs, memoryMb, mode }) {
  const res = await fetch(`${JUDGE_URL}/submissions`, {
    method: "POST",
    headers: headers(userId),
    body: JSON.stringify({ language, code, testCases, timeLimitMs, memoryMb, mode }),
  });
  const data = await readJson(res);
  if (!res.ok) throw judgeError(res, data);
  return data.token;
}

async function waitForResult(userId, token, { timeoutMs = 30000, intervalMs = 1000 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await fetch(`${JUDGE_URL}/submissions/${token}`, { headers: headers(userId) });
    const data = await readJson(res);
    if (!res.ok) throw judgeError(res, data);

    if (data.status === "completed") return data.result;
    if (data.status === "failed") {
      const err = new Error(data.error || "judging failed");
      err.status = 500;
      throw err;
    }
    await sleep(intervalMs);
  }
  const err = new Error("judge timed out");
  err.status = 504;
  throw err;
}

async function judgeCode(args, opts) {
  const token = await submitToJudge(args);
  return waitForResult(args.userId, token, opts);
}

module.exports = { judgeCode };