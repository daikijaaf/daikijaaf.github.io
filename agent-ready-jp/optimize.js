/* Agent-Ready JP: optimizer, JavaScript port.
 *
 * The definition of record is the Python module
 * agent_ready_lab/optimize.py. This file mirrors it: same fixes,
 * same change wording, same manual-item separation. Like the Python
 * version it only inserts and adds attributes — existing elements
 * are never deleted, reordered or rewritten, and visible body text
 * is never changed. Inferred content (description, alt, labels) is
 * flagged as a draft.
 *
 * Exposes window.AgentReadyOptimize { optimizeHtml, deriveManual,
 * applyRobotsProposal }.
 */
(function (global) {
  "use strict";
  const A = global.AgentReadyJP;

  // ------------------------------------------------------------- scanner
  const VOID = new Set(["meta", "link", "img", "input", "br", "hr", "source",
    "wbr", "area", "base", "col", "embed", "track", "param"]);
  const NO_TEXT_RUN = new Set(["script", "style", "textarea"]);
  const NOT_LABEL_TAGS = new Set(["a", "button", "label", "option", "script",
    "style", "h1", "h2", "h3", "h4", "h5", "h6", "title"]);

  function unescapeHtml(s) {
    return s.replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
            .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
            .replace(/&nbsp;/g, " ")
            .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
            .replace(/&amp;/g, "&");
  }

  function parseAttrs(raw) {
    const attrs = {};
    const body = raw.replace(/^<\/?[a-zA-Z][^\s/>]*/, "");
    const re = /([a-zA-Z_:][a-zA-Z0-9_:.\-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let m;
    while ((m = re.exec(body)) !== null) {
      attrs[m[1].toLowerCase()] = m[2] !== undefined ? m[2]
        : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : "";
    }
    return attrs;
  }

  function scanEditor(source) {
    const ed = {
      source, htmlTag: null, headOpenEnd: null, headCloseStart: null,
      titleCloseEnd: null, bodyCloseStart: null, metaTags: [], fields: [],
      images: [], ids: new Set(), lastRun: null,
    };
    const stack = [];
    let formDepth = 0;
    let lastHeading = "";
    let headingParts = null;
    let pendingField = null;
    let runStart = -1, runParts = [], runStack = null;

    function flushRun(endPos) {
      if (runStart >= 0) {
        const text = runParts.join("").replace(/\s+/g, " ").trim();
        if (text) {
          ed.lastRun = { start: runStart, end: endPos, text, stack: runStack, consumed: false };
        }
        runStart = -1; runParts = []; runStack = null;
      }
    }
    function addText(start, end, rawText) {
      if (stack.some(t => NO_TEXT_RUN.has(t))) { flushRun(start); return; }
      if (runStart < 0) { runStart = start; runStack = stack.slice(); }
      runParts.push(unescapeHtml(rawText));
      if (headingParts !== null) headingParts.push(unescapeHtml(rawText));
    }

    let i = 0;
    const n = source.length;
    while (i < n) {
      const lt = source.indexOf("<", i);
      if (lt < 0) { addText(i, n, source.slice(i)); break; }
      if (lt > i) addText(i, lt, source.slice(i, lt));
      if (source.startsWith("<!--", lt)) {
        const end = source.indexOf("-->", lt + 4);
        i = end < 0 ? n : end + 3;
        continue;
      }
      if (source.startsWith("<!", lt) || source.startsWith("<?", lt)) {
        const end = source.indexOf(">", lt + 2);
        i = end < 0 ? n : end + 1;
        continue;
      }
      // find tag end respecting quotes
      let j = lt + 1, quote = null;
      while (j < n) {
        const ch = source[j];
        if (quote) { if (ch === quote) quote = null; }
        else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === ">") break;
        j += 1;
      }
      const tagEnd = Math.min(j + 1, n);
      const raw = source.slice(lt, tagEnd);
      const endMatch = /^<\/\s*([a-zA-Z][a-zA-Z0-9-]*)/.exec(raw);
      if (endMatch) {
        flushRun(lt);
        const tag = endMatch[1].toLowerCase();
        if (tag === "head") ed.headCloseStart = lt;
        else if (tag === "title") ed.titleCloseEnd = tagEnd;
        else if (tag === "body") ed.bodyCloseStart = lt;
        else if (tag === "form") formDepth = Math.max(0, formDepth - 1);
        if (/^h[1-6]$/.test(tag) && headingParts !== null) {
          lastHeading = headingParts.join("").replace(/\s+/g, " ").trim();
          headingParts = null;
        }
        if (pendingField && tag === pendingField.name) {
          pendingField.end = tagEnd;
          pendingField = null;
        }
        const idx = stack.lastIndexOf(tag);
        if (idx >= 0) stack.length = idx;
        i = tagEnd;
        continue;
      }
      const startMatch = /^<\s*([a-zA-Z][a-zA-Z0-9-]*)/.exec(raw);
      if (!startMatch) { i = lt + 1; continue; }  // stray "<" in text
      flushRun(lt);
      const tag = startMatch[1].toLowerCase();
      const attrs = parseAttrs(raw);
      const selfClosing = /\/\s*>$/.test(raw);
      const rec = { start: lt, raw, attrs, end: tagEnd, stack: stack.slice() };
      if (attrs.id) ed.ids.add(attrs.id);
      if (tag === "html" && !ed.htmlTag) ed.htmlTag = rec;
      else if (tag === "head") ed.headOpenEnd = tagEnd;
      else if (tag === "meta") ed.metaTags.push(rec);
      else if (tag === "form") formDepth += 1;
      else if (/^h[1-6]$/.test(tag)) headingParts = [];
      if (["input", "select", "textarea"].includes(tag) && formDepth > 0) {
        const frec = { tag: rec, end: tagEnd, stack: stack.slice(),
                       run: ed.lastRun, name: tag };
        ed.fields.push(frec);
        if ((tag === "select" || tag === "textarea") && !selfClosing) pendingField = frec;
      } else if (tag === "img") {
        ed.images.push({ tag: rec, lastHeading });
      }
      if (!selfClosing && !VOID.has(tag)) stack.push(tag);
      i = tagEnd;
      // skip raw content of script/style (their text is not page text)
      if ((tag === "script" || tag === "style") && !selfClosing) {
        const close = source.toLowerCase().indexOf("</" + tag, i);
        if (close >= 0) i = close;
      }
    }
    flushRun(n);
    return ed;
  }

  // ------------------------------------------------------------- helpers
  function escapeAttr(v) {
    return String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;")
      .replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function applyEdits(source, edits) {
    let out = source;
    const sorted = edits.slice().sort((a, b) => (b[0] - a[0]) || (b[3] - a[3]));
    for (const [start, end, replacement] of sorted) {
      out = out.slice(0, start) + replacement + out.slice(end);
    }
    return out;
  }

  function attrInsertPos(tag) {
    return /\/\s*>$/.test(tag.raw) ? tag.end - 2 : tag.end - 1;
  }

  function replaceAttrValue(tag, name, newValue) {
    const re = new RegExp("(" + name + "\\s*=\\s*)(\"[^\"]*\"|'[^']*'|[^\\s>]+)", "i");
    const m = re.exec(tag.raw);
    if (!m) return null;
    const start = tag.start + m.index + m[1].length;
    return [start, start + m[2].length, '"' + escapeAttr(newValue) + '"'];
  }

  function detectDeclaredCharset(html) {
    const m = /<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9_-]+)/i.exec(html.slice(0, 4096));
    return m ? m[1] : "";
  }

  // ------------------------------------------------------------- semantics
  const SEMANTICS = [
    ["furigana", /(ふりがな|フリガナ|furigana|kana|カナ)/i],
    ["postal", /(郵便|〒|zip|postal|yuubin|yubin|zipcode)/i],
    ["prefecture", /(都道府県|todoufuken|todofuken|todouhuken|(^|[^a-z])pref)/i],
    ["tel", /(電話|(^|[^a-z])tel([^a-z]|$)|phone|denwa)/i],
    ["email", /(e-?mail|メール|(^|[^a-z])mail([^a-z]|$))/i],
    ["address", /(住所|address|jusho|juusho|jyuusho)/i],
    ["name", /(氏名|名前|お名前|フルネーム|(^|[^a-z])name([^a-z]|$)|namae)/i],
    ["password", /(パスワード|password|passwd)/i],
    ["company", /(会社名|勤務先|company)/i],
  ];
  const CANONICAL_LABEL = { furigana: "ふりがな", postal: "郵便番号",
    prefecture: "都道府県", tel: "電話番号", email: "メールアドレス",
    address: "住所", name: "氏名", password: "パスワード", company: "会社名" };
  const AUTOCOMPLETE = { postal: "postal-code", tel: "tel", email: "email",
    name: "name", address: "street-address", prefecture: "address-level1" };
  const INPUTMODE = { postal: "numeric", tel: "tel", email: "email" };
  const PREFECTURES = ["北海道","青森","岩手","宮城","秋田","山形","福島","茨城","栃木","群馬",
    "埼玉","千葉","東京","神奈川","新潟","富山","石川","福井","山梨","長野","岐阜","静岡","愛知",
    "三重","滋賀","京都","大阪","兵庫","奈良","和歌山","鳥取","島根","岡山","広島","山口","徳島",
    "香川","愛媛","高知","福岡","佐賀","長崎","熊本","大分","宮崎","鹿児島","沖縄"];

  function inferSemantics(blob) {
    for (const [key, re] of SEMANTICS) if (re.test(blob || "")) return key;
    return null;
  }

  function labelLike(text) {
    const t = (text || "").trim().replace(/[：:※＊*]+$/, "").trim();
    if (!t || [...t].length > 24) return null;
    if (/[。、！？…\n]/.test(t)) return null;
    return t;
  }

  // ------------------------------------------------------------- fixes
  function fixLang(ed, page, edits, changes, seq) {
    if (!ed.htmlTag) return;
    if (A.kanaRatio(page.text) < 0.02) return;
    const lang = (ed.htmlTag.attrs.lang || "").trim();
    if (lang.toLowerCase().startsWith("ja")) return;
    if (!lang) {
      const pos = ed.htmlTag.start + "<html".length;
      edits.push([pos, pos, ' lang="ja"', seq.v++]);
      changes.push({ item: "J1", kind: "属性追加", target: "<html> 要素",
        detail: "本文が日本語のため lang=\"ja\" を追加しました", draft: false, examples: [] });
    } else {
      const edit = replaceAttrValue(ed.htmlTag, "lang", "ja");
      if (edit) {
        edits.push([...edit, seq.v++]);
        changes.push({ item: "J1", kind: "属性値変更", target: "<html> 要素",
          detail: `lang="${lang}" を本文の言語に合わせて lang="ja" に変更しました`,
          draft: false, examples: [] });
      }
    }
  }

  function fixCharset(ed, declared, edits, changes, seq, result) {
    const dl = (declared || "").trim().toLowerCase();
    if (dl === "utf-8" || dl === "utf8") return;
    let charsetMeta = null;
    for (const t of ed.metaTags) {
      if ("charset" in t.attrs) { charsetMeta = t; break; }
      if ((t.attrs["http-equiv"] || "").toLowerCase() === "content-type" &&
          (t.attrs.content || "").toLowerCase().includes("charset")) { charsetMeta = t; break; }
    }
    if (!dl) {
      const pos = ed.headOpenEnd !== null ? ed.headOpenEnd
        : ed.htmlTag ? ed.htmlTag.end : 0;
      edits.push([pos, pos, '\n<meta charset="utf-8">', seq.v++]);
      result.declarationAdded = true;
      changes.push({ item: "J2", kind: "要素挿入", target: "<head> 内",
        detail: "文字コードの宣言がなかったため <meta charset=\"utf-8\"> を挿入しました（出力ファイルは UTF-8 で書き出します）",
        draft: false, examples: [] });
      return;
    }
    result.convertedFrom = dl;
    if (charsetMeta && "charset" in charsetMeta.attrs) {
      const edit = replaceAttrValue(charsetMeta, "charset", "utf-8");
      if (edit) edits.push([...edit, seq.v++]);
    } else if (charsetMeta) {
      const m = /(charset\s*=\s*)[a-zA-Z0-9_-]+/i.exec(charsetMeta.raw);
      if (m) {
        edits.push([charsetMeta.start + m.index, charsetMeta.start + m.index + m[0].length,
                    m[1] + "utf-8", seq.v++]);
      }
    } else {
      const pos = ed.headOpenEnd !== null ? ed.headOpenEnd
        : ed.htmlTag ? ed.htmlTag.end : 0;
      edits.push([pos, pos, '\n<meta charset="utf-8">', seq.v++]);
      result.review.push("文字コードは HTTP ヘッダーで宣言されていました。HTML 側に <meta charset=\"utf-8\"> を挿入しましたが、サーバーの Content-Type ヘッダーも UTF-8 に変更が必要です。");
    }
    changes.push({ item: "J2", kind: "宣言書き換え", target: "文字コード宣言",
      detail: `文字コード ${dl} を UTF-8 に変換しました（本文は既に復号済みの文字列を UTF-8 で書き出します）`,
      draft: false, examples: [] });
  }

  function draftDescription(page) {
    const chars = Array.from(page.text.replace(/\s+/g, " ").trim());
    if (chars.length <= 120) return chars.join("");
    const cut = chars.slice(0, 120).join("");
    const idx = cut.lastIndexOf("。");
    if (idx >= 40) return cut.slice(0, idx + 1);
    return cut + "…";
  }

  function fixMeta(ed, page, edits, changes, seq) {
    const desc = (page.meta.description || "").trim();
    const inserts = [];
    let draftDesc = "";
    if (!desc) {
      draftDesc = draftDescription(page);
      if (draftDesc) inserts.push(`<meta name="description" content="${escapeAttr(draftDesc)}">`);
    }
    if (!page.meta["og:title"] && page.title.trim()) {
      inserts.push(`<meta property="og:title" content="${escapeAttr(page.title.trim())}">`);
    }
    if (!page.meta["og:description"]) {
      const ogDesc = desc || draftDesc;
      if (ogDesc) inserts.push(`<meta property="og:description" content="${escapeAttr(ogDesc)}">`);
    }
    if (!inserts.length) return;
    const pos = ed.titleCloseEnd !== null ? ed.titleCloseEnd
      : ed.headOpenEnd !== null ? ed.headOpenEnd
      : ed.htmlTag ? ed.htmlTag.end : 0;
    edits.push([pos, pos, "\n" + inserts.join("\n"), seq.v++]);
    if (!desc) {
      changes.push({ item: "G5", kind: "要素挿入", target: "<head> 内",
        detail: "meta description がなかったため、本文の冒頭から抽出した下書きを挿入しました",
        draft: true, examples: [draftDesc] });
    }
    if (inserts.length > (desc ? 0 : 1)) {
      changes.push({ item: "G5", kind: "要素挿入", target: "<head> 内",
        detail: "不足していた og:title / og:description を、ページタイトルと説明文から補いました",
        draft: true, examples: [] });
    }
  }

  const COMMERCE_HINTS = ["カート", "ショッピング", "購入する", "お買い物", "checkout",
    "add-to-cart", "shopping-cart", "商品一覧"];
  const COMMERCE_TYPES = new Set(["Product", "Offer", "OnlineStore", "Store", "ProductGroup"]);

  function fixJsonLd(ed, page, url, edits, changes, seq, review) {
    let valid = 0;
    for (const raw of page.ldJsonBlocks) {
      try { JSON.parse(raw); valid += 1; } catch (e) {}
    }
    if (valid) return;
    if (page.ldJsonBlocks.length) {
      review.push("解釈できない JSON-LD ブロックが残っています。構文エラーの修正は内容の確認が必要なため自動では行っていません。");
    }
    const graph = [];
    const webpage = { "@type": "WebPage", name: page.title.trim() || "(タイトルなし)" };
    if (url) webpage.url = url;
    if (A.kanaRatio(page.text) >= 0.02) webpage.inLanguage = "ja";
    const desc = (page.meta.description || "").trim();
    if (desc) webpage.description = desc;
    graph.push(webpage);
    const blob = page.text + "\n" + ed.source;
    const isCommerce = COMMERCE_HINTS.some(h => blob.includes(h)) ||
      page.ldJsonTypes.some(t => COMMERCE_TYPES.has(t));
    if (isCommerce) {
      const org = { "@type": "Organization", name: webpage.name };
      if (url) org.url = url;
      graph.push(org);
    }
    // Match the Python port byte-for-byte in spirit: non-ASCII is
    // \uXXXX-escaped (Python json.dumps with ensure_ascii=True), which
    // also keeps the G10 token estimate identical on both sides.
    const payload = JSON.stringify({ "@context": "https://schema.org", "@graph": graph }, null, 2)
      .replace(/[\u007f-\uffff]/g, c =>
        "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
      .replace(/<\//g, "<\\/");
    const script = `\n<script type="application/ld+json">\n${payload}\n</script>`;
    const pos = ed.headCloseStart !== null ? ed.headCloseStart
      : ed.bodyCloseStart !== null ? ed.bodyCloseStart : ed.source.length;
    edits.push([pos, pos, script, seq.v++]);
    const types = graph.map(g => g["@type"]).join(", ");
    changes.push({ item: "G3", kind: "要素挿入", target: "</head> 直前",
      detail: `構造化データがなかったため、ページのタイトル・見出しから最小の JSON-LD（${types}）を生成して挿入しました`,
      draft: true, examples: [] });
  }

  function fieldBlob(pf, runText) {
    return [pf.name, pf.id, pf.labelText, pf.placeholder, runText || ""].join(" ");
  }

  function fixForms(ed, page, edits, changes, seq, review) {
    const pageFields = page.allFields;
    if (pageFields.length !== ed.fields.length) {
      review.push("フォーム項目の対応付けに失敗したため、フォームの自動修正は行っていません。");
      return;
    }
    const labelChanges = [], acChanges = [], imChanges = [];
    const usedIds = new Set(ed.ids);
    let counter = 0;
    ed.fields.forEach((rec, idx) => {
      const pf = pageFields[idx];
      const tag = rec.tag;
      const run = rec.run;
      const runLabel = run ? labelLike(run.text) : null;
      let semantics = inferSemantics(fieldBlob(pf, run ? run.text : ""));
      if (pf.tag === "select" && !semantics) {
        const hits = pf.options.filter(o => PREFECTURES.some(p => o.includes(p))).length;
        if (hits >= 10) semantics = "prefecture";
      }
      const hasLabel = !!(pf.labelText || pf.wrappedInLabel || pf.ariaLabel || pf.ariaLabelledby);
      const additions = [];
      const excluded = ["hidden", "submit", "button", "reset", "image"].includes(pf.type);
      if (!hasLabel && !excluded) {
        const canWrap = run && !run.consumed && runLabel &&
          JSON.stringify(run.stack) === JSON.stringify(rec.stack) &&
          !run.stack.some(t => NOT_LABEL_TAGS.has(t)) &&
          ed.source.slice(run.end, tag.start).trim() === "";
        if (canWrap) {
          let fid = pf.id;
          if (!fid) {
            counter += 1;
            while (usedIds.has("arl-field-" + counter)) counter += 1;
            fid = "arl-field-" + counter;
            usedIds.add(fid);
            additions.push(`id="${fid}"`);
          }
          edits.push([run.start, run.start, `<label for="${fid}">`, seq.v++]);
          edits.push([rec.end, rec.end, "</label>", seq.v++]);
          run.consumed = true;
          labelChanges.push(`${runLabel}（label 要素で関連付け）`);
        } else {
          const aria = runLabel || (pf.placeholder || "").trim() ||
            CANONICAL_LABEL[semantics] || "";
          if (aria) {
            additions.push(`aria-label="${escapeAttr(aria)}"`);
            labelChanges.push(`${aria}（aria-label で補完）`);
          } else {
            review.push(`フォーム項目（name="${pf.name || pf.id || pf.type}"）のラベルを推定できませんでした。人の確認が必要です。`);
          }
        }
      }
      if (semantics && !pf.autocomplete && AUTOCOMPLETE[semantics] && !excluded) {
        additions.push(`autocomplete="${AUTOCOMPLETE[semantics]}"`);
        acChanges.push(`${CANONICAL_LABEL[semantics]} → ${AUTOCOMPLETE[semantics]}`);
      }
      if (semantics && !pf.inputmode && INPUTMODE[semantics] &&
          pf.tag === "input" && ["text", "tel", "email", ""].includes(pf.type)) {
        additions.push(`inputmode="${INPUTMODE[semantics]}"`);
        imChanges.push(`${CANONICAL_LABEL[semantics]} → inputmode="${INPUTMODE[semantics]}"`);
      }
      if (additions.length) {
        edits.push([attrInsertPos(tag), attrInsertPos(tag),
                    " " + additions.join(" "), seq.v++]);
      }
    });
    if (labelChanges.length) {
      changes.push({ item: "G7", kind: "属性追加・要素挿入", target: "フォーム項目",
        detail: `label の無い項目 ${labelChanges.length} 件に、近傍テキストや項目名から推定したラベルを補完しました`,
        draft: true, examples: labelChanges.slice(0, 10) });
    }
    if (acChanges.length) {
      changes.push({ item: "G7", kind: "属性追加", target: "フォーム項目",
        detail: `個人情報系の項目 ${acChanges.length} 件に autocomplete を推定して付与しました`,
        draft: true, examples: acChanges.slice(0, 10) });
    }
    if (imChanges.length) {
      changes.push({ item: "J3", kind: "属性追加", target: "フォーム項目",
        detail: `全角/半角の入力制約として ${imChanges.length} 件に inputmode を補完しました`,
        draft: true, examples: imChanges.slice(0, 10) });
    }
  }

  const FILENAME_DROP = new Set(["img", "image", "pic", "bn", "sp", "pc", "photo_img"]);
  const GENERIC_HEADINGS = new Set(["詳細はこちら", "詳しくはこちら", "もっと見る",
    "一覧", "こちら", "トップ", "メニュー"]);

  function altFromFilename(src) {
    let base = (src || "").split("?")[0].split("#")[0].replace(/\/$/, "");
    base = base.slice(base.lastIndexOf("/") + 1);
    if (base.includes(".")) base = base.slice(0, base.lastIndexOf("."));
    if (!base) return null;
    if (/^[0-9a-fA-F]{16,}$/.test(base)) return null;
    const tokens = [];
    for (const t of base.split(/[-_\s]+/)) {
      if (!t || /^\d+$/.test(t) || FILENAME_DROP.has(t.toLowerCase())) continue;
      if (/^[A-Za-z]{0,2}\d+$/.test(t)) continue;
      tokens.push(t);
    }
    const text = tokens.join(" ").trim();
    if ([...text].length < 3) return null;
    if (!/[A-Za-z]{3,}|[\u3040-\u30ff\u4e00-\u9fff]/.test(text)) return null;
    return text;
  }

  function altFromHeading(heading) {
    const t = (heading || "").trim();
    if ([...t].length < 3 || GENERIC_HEADINGS.has(t) || t.endsWith("はこちら")) return null;
    return t;
  }

  function fixImages(ed, page, edits, changes, seq, review) {
    if (page.images.length !== ed.images.length) return;
    const fixed = [], skipped = [];
    ed.images.forEach((rec, idx) => {
      const [src, alt] = page.images[idx];
      if (alt !== null) return;
      const candidate = (rec.tag.attrs.title || "").trim() ||
        altFromFilename(src) || altFromHeading(rec.lastHeading);
      if (!candidate) { skipped.push(src || "(src なし)"); return; }
      const pos = attrInsertPos(rec.tag);
      edits.push([pos, pos, ` alt="${escapeAttr(candidate)}"`, seq.v++]);
      fixed.push(`${src} → ${candidate}`);
    });
    if (fixed.length) {
      changes.push({ item: "G4", kind: "属性追加", target: "画像",
        detail: `alt の無い画像 ${fixed.length} 件に、ファイル名・近傍の見出し・title 属性から推定した下書き alt を補完しました`,
        draft: true, examples: fixed.slice(0, 10) });
    }
    if (skipped.length) {
      review.push(`alt の下書きを推定できなかった画像が ${skipped.length} 件あります（例: ${skipped.slice(0, 5).join(", ")}）。装飾画像かどうかを含め、人の確認が必要です。`);
    }
  }

  // ------------------------------------------------------------- manual split
  const MANUAL_REASONS = {
    G4: "見出し構造（h1 の設置・階層）やランドマーク要素の追加は、ページのテンプレート改修が必要です。要素の並べ替えや新設は自動修正の対象外としています。",
    G6: "サイトマップは全ページの URL 一覧から作る必要があり、トップページだけでは生成できません。サーバー側での設置作業が必要です。",
    G8: "CAPTCHA の撤廃は、不正対策の方針判断と実装変更を伴います。エージェント向けの別経路（API 等）の併設を含め、人の判断が必要です。",
    G9: "本文を初期 HTML に含めるには、サーバー側レンダリング（SSR）や静的化というレンダリング方式の変更が必要です。",
    G10: "トークン効率の改善は、不要なスクリプトや重複マークアップの削減というテンプレート改修が必要です。属性の追加だけでは届きません。",
    J3: "ふりがな欄の追加や都道府県の選択式化は、フォームの設計変更（項目の追加・置き換え）であり、送信データの仕様にも影響します。",
    J4: "日本語 CAPTCHA の撤廃は、不正対策の方針判断と実装変更を伴います。",
    J5: "画像の中にしか無い文字情報を本文テキストにも併記するには、コンテンツ自体の書き換えが必要です。",
    J6: "日付・電話番号の表記（ISO 形式の併記、tel: リンク化）は、テンプレートまたはコンテンツの改修が必要です。",
    J7: "特定商取引法などの必須ページへの導線追加は、ナビゲーションの改修です。ページ自体が無い場合は作成も必要です。",
    G3: "構造化データの拡充（商品・料金などの事実の型付け）は、正確さの確認が必要なため最小構成までを自動化し、残りは手作業としています。",
    G5: "og:image など画像アセットを伴うメタ情報は、用意する画像の確認が必要なため自動では追加していません。",
    G7: "label 要素による恒久的な関連付けや、推定できなかった項目のラベル付けは、デザイン確認を含め手作業としています。",
  };
  const PACK_ITEMS = {
    G1: "設置パックの llms.txt を公開することで対応します（内容は下書きであり、公開前の確認が必要です）。",
    G2: "設置パックの robots.txt 提案を運営者が判断して適用することで対応します。方針の決定自体は自動化しません。",
  };

  function deriveManual(afterItems) {
    const pack = [], manual = [];
    for (const item of afterItems) {
      if (item.fraction === null || item.fraction >= 0.99) continue;
      if (PACK_ITEMS[item.id]) {
        pack.push({ item: item.id, name: item.name, reason: PACK_ITEMS[item.id] });
      } else {
        manual.push({ item: item.id, name: item.name,
          reason: MANUAL_REASONS[item.id] || "静的 HTML の属性追加・挿入では届かない項目です。" });
      }
    }
    return { pack, manual };
  }

  // ------------------------------------------------------------- robots proposal
  function applyRobotsProposal(robotsText) {
    const groups = A.parseRobots(robotsText || "");
    const blocked = A.AI_BOTS.filter(b => A.botBlocked(groups, b));
    if (!blocked.length) return robotsText;
    const specific = new Set();
    for (const [agents] of groups) for (const a of agents) specific.add(a.toLowerCase());
    const lines = (robotsText || "").split("\n");
    const toAppend = [];
    for (const bot of blocked) {
      if (specific.has(bot.toLowerCase())) {
        let inGroup = false;
        for (let i = 0; i < lines.length; i++) {
          const stripped = lines[i].split("#")[0].trim();
          if (!stripped.includes(":")) continue;
          const idx = stripped.indexOf(":");
          const key = stripped.slice(0, idx).trim().toLowerCase();
          const value = stripped.slice(idx + 1).trim();
          if (key === "user-agent") {
            inGroup = value.split(",").some(a => a.trim().toLowerCase() === bot.toLowerCase());
          } else if (key === "disallow" && inGroup && value === "/") {
            lines[i] = "Allow: /";
            inGroup = false;
          }
        }
      } else {
        toAppend.push(bot);
      }
    }
    let out = lines.join("\n").replace(/\n+$/, "");
    if (toAppend.length) {
      const block = toAppend.map(b => `User-agent: ${b}\nAllow: /`).join("\n\n");
      out = out ? out + "\n\n" + block : block;
    }
    return out + "\n";
  }

  // ------------------------------------------------------------- entry point
  function optimizeHtml(html, opts) {
    opts = opts || {};
    const url = opts.url || "";
    const declared = opts.declaredCharset !== undefined
      ? opts.declaredCharset : detectDeclaredCharset(html);
    const page = A.parsePage(html);
    const ed = scanEditor(html);
    const result = { html, changes: [], review: [], convertedFrom: "",
                     declarationAdded: false };
    const edits = [];
    const changes = [];
    const seq = { v: 0 };
    fixLang(ed, page, edits, changes, seq);
    fixCharset(ed, declared, edits, changes, seq, result);
    fixMeta(ed, page, edits, changes, seq);
    fixJsonLd(ed, page, url, edits, changes, seq, result.review);
    fixForms(ed, page, edits, changes, seq, result.review);
    fixImages(ed, page, edits, changes, seq, result.review);
    result.html = applyEdits(html, edits);
    result.changes = changes;
    return result;
  }

  const api = { optimizeHtml, deriveManual, applyRobotsProposal, scanEditor };
  global.AgentReadyOptimize = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
