import fs from "node:fs";
import path from "node:path";
import { spawn as defaultSpawn } from "node:child_process";

function shellQuote(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}

function defaultIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e && e.code === "EPERM") return true;
    return false;
  }
}

export function startRun({ cmd, dir, runsDir, label = "", spawn = defaultSpawn, now = Date.now() }) {
  fs.mkdirSync(runsDir, { recursive: true });
  const rand = Math.random().toString(36).slice(2, 10);
  const startedAt = now;
  const exitFile = path.join(runsDir, `run-${startedAt}-${rand}.exit`);
  const logFile = path.join(runsDir, `run-${startedAt}-${rand}.log`);
  const qExit = shellQuote(exitFile);
  const fullCmd = `(${cmd}); echo $? > ${qExit}.tmp && mv ${qExit}.tmp ${qExit}`;
  const child = spawn("sh", ["-c", fullCmd], {
    cwd: dir,
    detached: true,
    stdio: ["ignore", fs.openSync(logFile, "a"), fs.openSync(logFile, "a")],
  });
  child.unref();
  return { pid: child.pid, exitFile, logFile, cmd, label, startedAt };
}

export function addRun(mem, { pid, exitFile, logFile = "", cmd = "", label = "", startedAt = Date.now() } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error("Usage: handoff run add --pid PID --exit FILE");
  if (!exitFile) throw new Error("Usage: handoff run add --pid PID --exit FILE");
  const runs = mem.runs || (mem.runs = []);
  const n = runs.length ? Math.max(...runs.map((r) => r.n)) + 1 : 1;
  runs.push({ n, pid, exitFile, logFile, cmd: String(cmd).slice(0, 200), label, startedAt });
  return n;
}

export function probeRun(run, { isAlive = defaultIsAlive, readFile = fs.readFileSync } = {}) {
  try {
    const raw = readFile(run.exitFile, "utf8");
    const code = parseInt(String(raw).trim(), 10);
    if (!Number.isNaN(code) && /^-?\d+$/.test(String(raw).trim())) {
      return { state: "finished", code };
    }
  } catch {}
  if (isAlive(run.pid)) return { state: "running", code: null };
  return { state: "gone", code: null };
}

export function runsMark(runs, probe = probeRun) {
  if (!runs || !runs.length) return "";
  return runs.map((r) => {
    const { state, code } = probe(r);
    const read = r.readAt ? ":read" : ":unread";
    if (state === "finished") return `${r.n}:${state}:${code}${read}`;
    return `${r.n}:${state}`;
  }).join("|");
}

export function unreadOrAlive(runs, probe = probeRun) {
  const alive = [];
  const unread = [];
  for (const r of runs || []) {
    const { state } = probe(r);
    if (state === "running") alive.push(r.n);
    else if (!r.readAt) unread.push(r.n);
  }
  return { alive, unread };
}

export function markRead(mem, ns, now = Date.now()) {
  const runs = mem.runs || [];
  let count = 0;
  const set = new Set(ns);
  for (const r of runs) {
    if (!set.has(r.n)) continue;
    const { state } = probeRun(r);
    if (state === "running") continue;
    if (state === "finished" || state === "gone") {
      if (!r.readAt) { r.readAt = now; count++; }
    }
  }
  return count;
}

export function renderRuns(runs, probe = probeRun, nowMs = Date.now()) {
  if (!runs || !runs.length) return [];
  const sorted = [...runs].sort((a, b) => a.startedAt - b.startedAt);
  const capped = sorted.slice(-8);
  return capped.map((r) => {
    const { state, code } = probe(r);
    const durMs = Math.max(0, nowMs - (r.startedAt || nowMs));
    const mins = Math.round(durMs / 60000);
    const cmd = r.cmd ? `\`${r.cmd}\`` : "";
    const exit = r.exitFile || "";
    if (state === "running") {
      return `- R${r.n} · pid ${r.pid} · running ${mins}m · ${cmd} · exit file ${exit}`.trim();
    }
    if (state === "finished") {
      const read = r.readAt ? "" : " (not read yet)";
      return `- R${r.n} · pid ${r.pid} · FINISHED exit ${code}${read} · ${cmd} · exit file ${exit}`.trim();
    }
    return `- R${r.n} · pid ${r.pid} · GONE without an exit code · ${cmd} · exit file ${exit}`.trim();
  });
}
