/**
 * RUNNER — 受付PCの印刷プログラム（M4）
 *
 * 役割:
 *  - HUB の EventRoom へ SSE 接続し print_job を受信（主経路）
 *  - 同時に /queue をポーリング（SSE 切断時の取りこぼし回復・従経路）
 *  - 受信ジョブを直列キーティング（プリンタ1台前提・1枚ずつ）
 *  - P4: job のデザイン（＋fields）を共通レンダラー（renderer.mjs）で命令列化して印刷
 *    （print_design 未設定の job は RUNNER 既定デザイン DEFAULT_DESIGN で描画）
 *  - 印刷結果を /status へ報告（printed / failed）
 *  - ローカル管理画面（キュー表示・リプリント・テスト印刷）
 *
 * 起動:
 *   HUB_TOKEN=$(cat ../secrets/hub-token.txt | sed 's/.*: //') \
 *   HUB_URL=https://hinogaku-hub.hinogakupta.workers.dev EVENT_ID=tfd2026 \
 *   node src/runner.mjs
 *
 * 印刷バックエンド既定は mock（実プリンタ非接続）。実機は PRINT_BACKEND で切替。
 */

import http from "node:http";
import { loadBackend } from "./printers/index.mjs";
import { renderLabel, DEFAULT_DESIGN } from "./renderer.mjs";

// ---- 設定（環境変数） ----
const HUB_URL = process.env.HUB_URL ?? "https://hinogaku-hub.hinogakupta.workers.dev";
const EVENT_ID = process.env.EVENT_ID ?? "tfd2026";
const HUB_TOKEN = process.env.HUB_TOKEN;
const PRINT_BACKEND = process.env.PRINT_BACKEND ?? "mock";
const ADMIN_PORT = Number(process.env.ADMIN_PORT ?? 8787);
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? 5000);

if (!HUB_TOKEN) {
  console.error("HUB_TOKEN が未設定です。secrets/hub-token.txt の値を env で渡してください。");
  process.exit(1);
}

const backend = await loadBackend(PRINT_BACKEND);
console.log(`[runner] HUB=${HUB_URL} event=${EVENT_ID} backend=${backend.name} admin=:${ADMIN_PORT}`);

// ---- 状態 ----
const queue = [];                       // 直列印刷待ち（PrintJob）
const registry = new Map();             // 既知ジョブ（id→job） 管理画面・重複排除用
let printing = false;                   // 直列ループ実行中フラグ
let sseConnected = false;
let lastPoll = 0;
let printedCount = 0;
let failedCount = 0;

// ---- ジョブ取り込み（重複排除つき） ----
function enqueueJob(job) {
  if (registry.has(job.id)) return;
  registry.set(job.id, job);
  queue.push(job);
  const label = job.fields?.["よみがな"] ?? job.fields?.["受付番号"] ?? job.id;
  const designName = job.design?.name ?? "RUNNER 既定";
  console.log(`[enqueue] ${job.id}  ${label}  design=${designName}`);
  void processQueue();
}

// ---- 直列印刷ループ（1枚ずつ） ----
async function processQueue() {
  if (printing) return;
  printing = true;
  while (queue.length > 0) {
    const job = queue.shift();
    try {
      // P4: デザイン（job 同梱・無ければ RUNNER 既定）＋fields → 命令列（共通レンダラー）
      //     → backend へ（transport のみ・§2 レイヤ②③の分離）
      const label = renderLabel(job.design ?? DEFAULT_DESIGN, job.fields ?? {});
      await backend.print(label);
      job.status = "printed";
      printedCount++;
      await reportStatus(job.id, "printed");
      console.log(`[printed] ${job.id}  design=${label.designName}`);
    } catch (err) {
      job.status = "failed";
      failedCount++;
      await reportStatus(job.id, "failed");
      console.error(`[failed] ${job.id}: ${err?.message ?? err}`);
    }
  }
  printing = false;
}

// ---- 印刷結果を HUB へ報告 ----
async function reportStatus(id, status) {
  try {
    const res = await fetch(`${HUB_URL}/api/event/${EVENT_ID}/status`, {
      method: "POST",
      headers: { Authorization: `Bearer ${HUB_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id, status }),
    });
    if (!res.ok) console.error(`[status] ${res.status} for ${id}`);
  } catch (err) {
    console.error(`[status] 報告失敗 ${id}: ${err?.message ?? err}`);
  }
}

// ---- SSE 受信（主経路・自動再接続） ----
async function connectSSE() {
  for (;;) {
    try {
      const res = await fetch(`${HUB_URL}/api/event/${EVENT_ID}/stream`, {
        headers: { Authorization: `Bearer ${HUB_TOKEN}`, Accept: "text/event-stream" },
      });
      if (!res.ok || !res.body) throw new Error(`SSE ${res.status}`);
      sseConnected = true;
      console.log("[sse] connected");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let sep;
        while ((sep = buf.indexOf("\n\n")) >= 0) {
          const raw = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          handleSSEEvent(raw);
        }
      }
      sseConnected = false;
      console.warn("[sse] stream ended; reconnecting…");
    } catch (err) {
      sseConnected = false;
      console.error(`[sse] ${err?.message ?? err}; reconnecting in 5s…`);
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
}

function handleSSEEvent(raw) {
  let event = "";
  let data = "";
  for (const line of raw.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data += line.slice(5).trim();
  }
  if (event === "print_job" && data) {
    try {
      enqueueJob(JSON.parse(data));
    } catch (err) {
      console.error(`[sse] bad payload: ${err?.message ?? err}`);
    }
  }
  // ": ping" 等のコメント行は無視
}

// ---- ポーリング（従経路・SSE 取りこぼし回復） ----
async function pollOnce() {
  try {
    const res = await fetch(`${HUB_URL}/api/event/${EVENT_ID}/queue`, {
      headers: { Authorization: `Bearer ${HUB_TOKEN}` },
    });
    if (!res.ok) return;
    const { jobs } = await res.json();
    lastPoll = Date.now();
    let picked = 0;
    for (const job of jobs ?? []) {
      if (job.status === "pending" && !registry.has(job.id)) {
        enqueueJob(job);
        picked++;
      }
    }
    if (picked > 0) console.log(`[poll] picked ${picked} pending job(s)`);
  } catch (err) {
    console.error(`[poll] ${err?.message ?? err}`);
  }
}

// ---- ローカル管理画面 ----
function adminHtml() {
  const jobs = [...registry.values()];
  const rows = jobs
    .map((j) => {
      const label = Object.entries(j.fields ?? {}).map(([k, v]) => `${k}:${v}`).join(" ");
      return `<tr><td>${j.id.slice(0, 8)}</td><td>${j.status}</td><td>${esc(label)}</td></tr>`;
    })
    .join("");
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>RUNNER 管理</title>
<style>
body{font-family:system-ui,sans-serif;background:#f6f7f9;margin:0;padding:24px;color:#222}
h1{font-size:18px} .card{background:#fff;border:1px solid #ddd;border-radius:8px;padding:16px;max-width:760px}
table{border-collapse:collapse;width:100%} td,th{border:1px solid #ccc;padding:6px;font-size:13px}
button{background:#2563eb;color:#fff;border:none;border-radius:6px;padding:8px 14px;cursor:pointer}
input{padding:8px;border:1px solid #bbb;border-radius:6px}
.ok{color:#1a7f1a}.bad{color:#b02a2a}
</style></head><body>
<h1>RUNNER 管理（${EVENT_ID}）</h1>
<div class="card">
<p>SSE: <b class="${sseConnected ? "ok" : "bad"}">${sseConnected ? "接続中" : "切断"}</b>
　最終ポーリング: ${lastPoll ? new Date(lastPoll).toLocaleTimeString() : "—"}
　印刷済: ${printedCount}　失敗: ${failedCount}　待機: ${queue.length}</p>
<p><button onclick="testPrint()">テスト印刷</button>
　リプリント: <input id="rid" placeholder="ジョブID(8桁)"> <button onclick="reprint()">再印刷</button></p>
<table><tr><th>job</th><th>status</th><th>fields</th></tr>${rows}</table>
<p class="bad" id="msg"></p>
</div>
<script>
async function post(url,body){const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body||{})});const j=await r.json();document.getElementById("msg").textContent=(j.ok?"OK: ":"NG: ")+JSON.stringify(j);return j;}
function testPrint(){post("/test");}
function reprint(){const id=document.getElementById("rid").value.trim();if(!id){document.getElementById("msg").textContent="IDを入力";return;}post("/reprint",{id});}
</script>
</body></html>`;
}

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const admin = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${ADMIN_PORT}`);
  if (url.pathname === "/" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(adminHtml());
    return;
  }
  if (url.pathname === "/test" && req.method === "POST") {
    const job = { id: `test-${Date.now()}`, fields: { よみがな: "テスト印刷", カテゴリ: "地域", 受付番号: "001", 窓口: "TEST", 到着時刻: new Date().toISOString() }, design: null, status: "printed", createdAt: Date.now() };
    try {
      const label = renderLabel(job.design ?? DEFAULT_DESIGN, job.fields);
      await backend.print(label);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: String(err?.message ?? err) }));
    }
    return;
  }
  if (url.pathname === "/reprint" && req.method === "POST") {
    let body = {};
    try { body = await (await req.json() ?? {}); } catch { body = {}; }
    const id = String(body.id ?? "").trim();
    const job = registry.get(id) || [...registry.values()].find((j) => j.id.startsWith(id));
    if (!job) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "job not found" }));
      return;
    }
    try {
      const label = renderLabel(job.design ?? DEFAULT_DESIGN, job.fields ?? {});
      await backend.print(label);
      job.status = "printed";
      printedCount++;
      await reportStatus(job.id, "printed");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, id: job.id }));
    } catch (err) {
      job.status = "failed";
      failedCount++;
      await reportStatus(job.id, "failed");
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: String(err?.message ?? err) }));
    }
    return;
  }
  res.writeHead(404);
  res.end();
});

// ---- 起動 ----
admin.listen(ADMIN_PORT, () => console.log(`[admin] http://localhost:${ADMIN_PORT}/`));
void connectSSE();
void pollOnce();
setInterval(pollOnce, POLL_INTERVAL_MS);

process.on("SIGINT", () => {
  console.log("[runner] shutting down");
  admin.close();
  process.exit(0);
});