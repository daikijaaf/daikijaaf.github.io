/* Agent-Ready JP web app: UI wiring, URL/paste diagnosis, bundled
* samples, fixture self-diagnosis, and the opt-in in-browser LLM.
*
* The deterministic diagnosis lives in checks.js (a port of the
* Python module, which is the definition of record). The LLM here is
* auxiliary only: its output is shown separately and never enters the
* deterministic score, and it is not part of the Python-side measured
* results in samples_data.js.
*/
(function () {
"use strict";
const A = window.AgentReadyJP;
const O = window.AgentReadyOptimize;
const $ = id => document.getElementById(id);
const STATUS_LABEL = { pass: "合格", partial: "一部", fail: "不合格", unknown: "判定不能"};
const CATEGORY_LABEL = { general: "一般", japanese: "日本語特化"};

// Last diagnosis, used by the draft button and the LLM tasks.
let lastDiagnosis = null; // { url, page, report}
// Parts of the last diagnosis (raw HTML and external conditions),
// used by the optimizer. Null for bundled samples (no raw HTML).
let lastParts = null;

// ---------------------------------------------------------------- tabs
const tabs = ["url", "paste", "samples", "fixtures", "llm"];
function showTab(name) {
for (const t of tabs) {
$("panel-" + t).classList.toggle("hidden", t!== name);
$("tab-" + t).classList.toggle("active", t === name);
}
}
for (const t of tabs) $("tab-" + t).addEventListener("click", () => showTab(t));

// ---------------------------------------------------------------- render
function renderReport(report, url) {
$("result").classList.remove("hidden");
$("score-num").textContent = report.score === null? "—": String(report.score);
const unknown = report.items.filter(i => i.fraction === null).map(i => i.id);
$("score-note").textContent =
`/ 100（獲得 ${report.earned} 点 ÷ 判定可能な重み ${report.applicableWeight}）` +
(unknown.length? ` / 判定不能: ${unknown.join(", ")}（推測で点数を付けず分母から除いています）`: "") +
(url? ` / 対象: ${url}`: "");
const body = $("result-body");
body.innerHTML = "";
for (const it of report.items) {
const tr = document.createElement("tr");
const pts = it.fraction === null? "—": `${it.points}/${it.weight}`;
tr.innerHTML =
`<td>${it.id} ${escapeHtml(it.name)}</td>` +
`<td>${CATEGORY_LABEL[it.category]}</td>` +
`<td class="st-${it.status}">${STATUS_LABEL[it.status]}</td>` +
`<td>${pts}</td>` +
`<td><div class="detail">${escapeHtml(it.detail)}</div>` +
`<div class="feedback">${escapeHtml(it.feedback)}</div></td>`;
body.appendChild(tr);
}
$("draft-out").classList.add("hidden");
}

function escapeHtml(s) {
return String(s).replace(/[&<>"']/g, c =>
({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
}

function setLast(url, report) {
lastDiagnosis = { url: url || "", page: report.page, report};
updateLlmButtons();
}

// ---------------------------------------------------------------- URL mode
async function fetchText(url) {
const resp = await fetch(url, { credentials: "omit"});
const text = await resp.text();
return { status: resp.status, text, contentType: resp.headers.get("content-type") || ""};
}

$("url-go").addEventListener("click", async () => {
const url = $("url-input").value.trim();
if (!url) { $("url-status").textContent = "URL を入力してください。"; return;}
$("url-status").textContent = "取得中です…";
let main;
try {
main = await fetchText(url);
if (main.status >= 400) throw new Error("HTTP " + main.status);
} catch (err) {
$("url-status").textContent =
`このサイトはブラウザから直接取得できませんでした（${err.message}）。` +
"CORS の制約によるもので、仕様どおり「HTML を貼り付けて診断」に切り替えます。" +
"対象ページをブラウザで開き、ページのソースをコピーして貼り付けてください。";
$("paste-base").value = url;
showTab("paste");
return;
}
const origin = new URL(url).origin;
const parts = { html: main.text, declaredCharset: undefined};
parts.declaredCharset = A? undefined: undefined;
// charset: prefer the response header, else the meta declaration.
const headerCharset = /charset=([a-zA-Z0-9_-]+)/i.exec(main.contentType || "");
parts.declaredCharset = headerCharset? headerCharset[1]: undefined;
try {
const robots = await fetchText(origin + "/robots.txt");
parts.robotsStatus = robots.status; parts.robotsText = robots.text;
} catch (e) { parts.robotsError = String(e);}
try {
const llms = await fetchText(origin + "/llms.txt");
parts.llmsStatus = llms.status; parts.llmsText = llms.text;
} catch (e) { parts.llmsError = String(e);}
// sitemap probe: robots Sitemap lines, then /sitemap.xml
parts.sitemap = "unknown"; parts.sitemapDetail = "";
const candidates = [];
if (parts.robotsText) {
for (const m of parts.robotsText.matchAll(/^\s*sitemap:\s*(\S+)/gim)) candidates.push(m[1]);
}
candidates.push(origin + "/sitemap.xml");
let saw404 = false;
for (const cand of candidates) {
try {
const r = await fetchText(cand);
if (r.status >= 200 && r.status < 300) {
parts.sitemap = "found"; parts.sitemapDetail = `サイトマップが取得できます: ${cand}`;
break;
}
if (r.status === 404) saw404 = true;
} catch (e) { /* keep probing */}
}
if (parts.sitemap === "unknown" && saw404) {
parts.sitemap = "absent";
parts.sitemapDetail = "robots.txt の Sitemap 行も /sitemap.xml も見つかりません";
}
const report = A.diagnoseParts(parts);
if (!parts.declaredCharset) { /* diagnoseParts auto-detects from the HTML */}
$("url-status").textContent = "診断が完了しました。";
renderReport(report, url);
setLast(url, report);
lastParts = parts;
});

// ---------------------------------------------------------------- paste mode
$("paste-llms").addEventListener("change", () => {
$("paste-llms-text").classList.toggle("hidden", $("paste-llms").value!== "present");
});
$("paste-go").addEventListener("click", () => {
const html = $("paste-html").value;
if (!html.trim()) { alert("HTML を貼り付けてください。"); return;}
const parts = { html};
if ($("paste-robots-404").checked) {
parts.robotsStatus = 404; parts.robotsText = "";
} else if ($("paste-robots").value.trim()) {
parts.robotsStatus = 200; parts.robotsText = $("paste-robots").value;
}
const llmsSel = $("paste-llms").value;
if (llmsSel === "absent") { parts.llmsStatus = 404; parts.llmsText = "";}
else if (llmsSel === "present") { parts.llmsStatus = 200; parts.llmsText = $("paste-llms-text").value;}
parts.sitemap = $("paste-sitemap").value;
const report = A.diagnoseParts(parts);
renderReport(report, $("paste-base").value.trim());
setLast($("paste-base").value.trim(), report);
lastParts = parts;
});

// ---------------------------------------------------------------- samples
function renderSamples() {
const list = $("sample-list");
list.innerHTML = "";
for (const entry of window.MEASUREMENT_DATA || []) {
const btn = document.createElement("button");
btn.className = "action secondary";
if (entry.ok) {
btn.textContent = `${entry.label} — スコア ${entry.score}（${entry.url}）`;
btn.addEventListener("click", () => {
const report = { score: entry.score, earned: entry.earned_points,
applicableWeight: entry.applicable_weight, items: entry.items, page: null};
renderReport(report, `${entry.url}（取得: ${entry.fetched_at} / HTTP ${entry.http_status}）`);
lastDiagnosis = null;
lastParts = null;
updateLlmButtons();
});
} else {
btn.textContent = `${entry.label} — 取得失敗（${entry.url}）: status=${entry.status} ${entry.error}`;
btn.disabled = true;
}
list.appendChild(btn);
}
}
renderSamples();

// ---------------------------------------------------------------- fixtures
function runFixture(key) {
const fx = window.FIXTURES[key];
const parts = {
html: fx.html, robotsStatus: fx.robotsStatus, robotsText: fx.robotsText,
llmsStatus: fx.llmsStatus, llmsText: fx.llmsText, sitemap: fx.sitemap,
declaredCharset: fx.declaredCharset,
};
const report = A.diagnoseParts(parts);
renderReport(report, `フィクスチャ: ${key}`);
setLast("", report);
lastParts = parts;
const exp = fx.expected;
let ok = true, msg = "";
if (exp.min!== undefined) { ok = report.score >= exp.min; msg = `期待値: ${exp.min} 以上`;}
if (exp.max!== undefined) { ok = report.score <= exp.max; msg = `期待値: ${exp.max} 以下`;}
$("fixture-verdict").textContent =
`${exp.note} / 実測スコア ${report.score} → ${ok? "一致（移植は期待どおり）": "不一致（移植の不整合の可能性があります）"}`;
// Optimize parity: the JS optimizer must reproduce the Python
// optimizer's scores and change items on the same fixture.
if (fx.optimize) {
const pipe = optimizePipeline(parts, "https://example.jp/");
const expOpt = fx.optimize;
const jsItems = pipe.opt.changes.map(c => c.item).sort();
const itemsOk = JSON.stringify(jsItems) === JSON.stringify(expOpt.changeItems.slice().sort());
const scoresOk = pipe.after.score === expOpt.afterScore &&
(!pipe.pack || pipe.pack.score === expOpt.afterPackScore) &&
pipe.opt.convertedFrom === expOpt.convertedFrom;
$("fixture-opt-verdict").textContent =
`最適化の自己診断: 修正後スコア JS ${pipe.after.score} / Python ${expOpt.afterScore}、` +
`パック適用後 JS ${pipe.pack? pipe.pack.score: "—"} / Python ${expOpt.afterPackScore}、` +
`変更項目 ${itemsOk? "一致": "不一致"} → ` +
((itemsOk && scoresOk)? "一致（最適化の移植は期待どおり）": "不一致（最適化の移植の不整合の可能性があります）");
}
showTab("fixtures");
$("result").scrollIntoView({ behavior: "smooth"});
}
$("fixture-good").addEventListener("click", () => runFixture("good"));
$("fixture-bad").addEventListener("click", () => runFixture("bad"));

// ---------------------------------------------------------------- draft (deterministic)
$("draft-btn").addEventListener("click", () => {
if (!lastDiagnosis ||!lastDiagnosis.page) {
alert("先に診断を実行してください（実測済みサンプルは下書き生成の対象外です）。");
return;
}
const url = lastDiagnosis.url || "https://example.jp/";
const draft = A.buildLlmsDraft(url, lastDiagnosis.page);
const out = $("draft-out");
out.textContent = draft;
out.classList.remove("hidden");
});

// ---------------------------------------------------------------- optimize (deterministic)
function optimizePipeline(parts, url) {
const opt = O.optimizeHtml(parts.html, {
url: url || "", declaredCharset: parts.declaredCharset });
const afterCharset = (opt.convertedFrom || opt.declarationAdded)
? "utf-8": parts.declaredCharset;
const afterParts = Object.assign({}, parts,
{ html: opt.html, declaredCharset: afterCharset });
const after = A.diagnoseParts(afterParts);
let pack = null;
if (parts.robotsStatus !== undefined && parts.robotsStatus !== null) {
const beforePage = A.parsePage(parts.html);
const draft = A.buildLlmsDraft(url || "https://example.jp/", beforePage);
const proposed = O.applyRobotsProposal(parts.robotsText || "");
pack = A.diagnoseParts(Object.assign({}, afterParts,
{ robotsStatus: 200, robotsText: proposed,
llmsStatus: 200, llmsText: draft }));
}
return { opt, after, pack };
}

function ptsOf(item) {
return item.fraction === null? "判定不能": `${item.points}/${item.weight}`;
}

function renderOptimize(before, pipe) {
const { opt, after, pack } = pipe;
$("opt-result").classList.remove("hidden");
$("opt-summary").textContent =
`スコア: 診断時 ${before.score} → 修正後 ${after.score}` +
(pack? ` → パック適用後（想定） ${pack.score}`: "") +
(opt.convertedFrom? ` / 文字コードを ${opt.convertedFrom} から UTF-8 に変換`: "") +
"（パック適用後はシミュレーションで、実際のサイトは変更していません）";
const body = $("opt-body");
body.innerHTML = "";
const afterById = {}, packById = {};
for (const it of after.items) afterById[it.id] = it;
if (pack) for (const it of pack.items) packById[it.id] = it;
for (const it of before.items) {
const tr = document.createElement("tr");
tr.innerHTML = `<td>${it.id} ${escapeHtml(it.name)}</td>` +
`<td>${ptsOf(it)}</td><td>${ptsOf(afterById[it.id])}</td>` +
`<td>${pack? ptsOf(packById[it.id]): "—"}</td>`;
body.appendChild(tr);
}
const changesUl = $("opt-changes");
changesUl.innerHTML = "";
if (!opt.changes.length) {
const li = document.createElement("li");
li.textContent = "自動修正の対象はありませんでした。";
changesUl.appendChild(li);
}
for (const c of opt.changes) {
const li = document.createElement("li");
li.textContent = `[${c.item}] ${c.kind}: ${c.target} — ${c.detail}` +
(c.draft? "（下書き・推定）": "");
changesUl.appendChild(li);
for (const ex of c.examples || []) {
const sub = document.createElement("li");
sub.textContent = ex;
sub.style.marginLeft = "1.5em";
changesUl.appendChild(sub);
}
}
const split = O.deriveManual(after.items);
const fill = (id, items, emptyText) => {
const ul = $(id);
ul.innerHTML = "";
if (!items.length) {
const li = document.createElement("li");
li.textContent = emptyText;
ul.appendChild(li);
}
for (const m of items) {
const li = document.createElement("li");
li.textContent = `[${m.item}] ${m.name}: ${m.reason}`;
ul.appendChild(li);
}
};
fill("opt-pack", split.pack, "設置パックで対応する項目はありません。");
fill("opt-manual", split.manual, "手作業が必要な項目は残っていません。");
$("opt-review-wrap").classList.toggle("hidden", !opt.review.length);
const reviewUl = $("opt-review");
reviewUl.innerHTML = "";
for (const r of opt.review) {
const li = document.createElement("li");
li.textContent = r;
reviewUl.appendChild(li);
}
$("opt-html").value = opt.html;
$("opt-download").onclick = () => {
const blob = new Blob([opt.html], { type: "text/html;charset=utf-8"});
const a = document.createElement("a");
a.href = URL.createObjectURL(blob);
a.download = "page-optimized.html";
a.click();
URL.revokeObjectURL(a.href);
};
}

$("opt-btn").addEventListener("click", () => {
if (!lastParts || !lastDiagnosis) {
alert("先に URL 診断か貼り付け診断を実行してください（実測済みサンプルは HTML を同梱していないため最適化の対象外です）。");
return;
}
const pipe = optimizePipeline(lastParts, lastDiagnosis.url || "");
renderOptimize(lastDiagnosis.report, pipe);
});

// ---------------------------------------------------------------- LLM
const MODEL_ID = "LiquidAI/LFM2.5-1.2B-JP-202606-ONNX";
let llmPipeline = null;
let llmTokenizer = null;

function llmEnvNote() {
const hasGpu =!!navigator.gpu;
const ua = navigator.userAgent;
const isChromium = /Chrome|Edg/.test(ua) &&!/OPR/.test(ua);
$("llm-env").textContent =
`この環境: WebGPU ${hasGpu? "あり": "なし"} / ${isChromium? "Chromium 系": "Chromium 系以外"}` +
(hasGpu && isChromium
? " — 主対象の環境です。"
: " — 主対象（Chrome / Edge デスクトップ＋WebGPU）以外の環境は「動作未確認」です。動くかどうかは保証しません。");
}
llmEnvNote();

function updateLlmButtons() {
const ready =!!llmPipeline;
$("llm-judge").disabled =!(ready && lastDiagnosis);
$("llm-draft").disabled =!(ready && lastDiagnosis);
}

$("llm-load").addEventListener("click", async () => {
$("llm-status").textContent = "Transformers.js を CDN から読み込んでいます…";
try {
const { pipeline, env} = await import(
"https://cdn.jsdelivr.net/npm/@huggingface/transformers@3/dist/transformers.min.js");
env.allowLocalModels = false;
$("llm-status").textContent =
"モデルを Hugging Face の CDN からダウンロードしています（約 744MB、時間がかかります）…";
llmPipeline = await pipeline("text-generation", MODEL_ID, {
dtype: "q4f16",
device: "webgpu",
progress_callback: p => {
if (p && p.status === "progress" && p.total) {
$("llm-status").textContent =
`ダウンロード中: ${p.file || ""} ${Math.round(p.loaded / p.total * 100)}%`;
}
},
});
llmTokenizer = llmPipeline.tokenizer;
$("llm-status").textContent = "モデルの読み込みが完了しました。";
} catch (err) {
$("llm-status").textContent =
`読み込みに失敗しました: ${err.message}。この環境では動作未確認のため、失敗しても決定的チェックには影響しません。`;
llmPipeline = null;
}
updateLlmButtons();
});

$("llm-delete").addEventListener("click", async () => {
try {
const keys = await caches.keys();
let deleted = 0;
for (const key of keys) {
if (/transformers|huggingface|lfm/i.test(key)) {
if (await caches.delete(key)) deleted += 1;
}
}
$("llm-status").textContent =
`キャッシュを ${deleted} 件削除しました。残りがある場合は、ブラウザの設定からこのサイトのデータを削除してください（モデルは Cache API に保存されます）。`;
} catch (err) {
$("llm-status").textContent = `削除に失敗しました: ${err.message}。ブラウザの設定からこのサイトのデータを削除してください。`;
}
});

async function llmGenerate(prompt, maxNewTokens) {
let text = prompt;
if (llmTokenizer && typeof llmTokenizer.apply_chat_template === "function") {
text = llmTokenizer.apply_chat_template(
[{ role: "user", content: prompt}], { tokenize: false, add_generation_prompt: true});
}
const out = await llmPipeline(text, {
max_new_tokens: maxNewTokens, do_sample: false, return_full_text: false,
});
const generated = Array.isArray(out)? out[0].generated_text: out.generated_text;
return String(generated).trim();
}

function pageMaterial() {
const page = lastDiagnosis.page;
const headings = page.headings.slice(0, 15).map(([lv, t]) => `h${lv}: ${t}`).join("\n");
const links = page.links.filter(([, t]) => t).slice(0, 25).map(([, t]) => t).join("、");
const labels = page.allFields.map(f => f.labelText || f.placeholder || f.name).filter(Boolean)
.slice(0, 20).join("、");
return { headings, links, labels, title: page.title};
}

$("llm-judge").addEventListener("click", async () => {
if (!llmPipeline ||!lastDiagnosis) return;
const m = pageMaterial();
const prompt =
"あなたはウェブサイトの分かりやすさを評価する専門家です。次のページについて、" +
"AI エージェントが目的のページや手続きにたどり着く観点で、ナビゲーションとラベルの分かりやすさを日本語で簡潔に評価し、" +
"分かりにくい点を最大3つ挙げてください。これは補助判定であり、決定的な採点ではありません。\n\n" +
`タイトル: ${m.title}\n見出し:\n${m.headings}\nリンク文言: ${m.links}\nフォームのラベル: ${m.labels || "（なし）"}`;
$("llm-judge-out").classList.remove("hidden");
$("llm-judge-out").textContent = "生成中です…";
try {
const text = await llmGenerate(prompt, 350);
$("llm-judge-out").textContent =
"\n\n" + text;
} catch (err) {
$("llm-judge-out").textContent = `生成に失敗しました: ${err.message}`;
}
});

$("llm-draft").addEventListener("click", async () => {
if (!llmPipeline ||!lastDiagnosis) return;
const m = pageMaterial();
const prompt =
"次のウェブサイトについて、AI エージェント向けの要約ファイル（llms.txt 形式）の下書きを日本語で書いてください。" +
"サイト名、1〜2文の説明、主要セクションと主要リンクの箇条書きを含めてください。これは下書きであり、公開前に人の確認が必要です。\n\n" +
`タイトル: ${m.title}\n見出し:\n${m.headings}\nリンク文言: ${m.links}`;
$("llm-draft-out").classList.remove("hidden");
$("llm-draft-out").textContent = "生成中です…";
try {
const text = await llmGenerate(prompt, 450);
$("llm-draft-out").textContent =
"<!-- LLM が生成した下書きです。内容を確認してから公開してください。 -->\n" + text;
} catch (err) {
$("llm-draft-out").textContent = `生成に失敗しました: ${err.message}`;
}
});

updateLlmButtons();
})();
