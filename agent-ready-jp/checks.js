/* Agent-Ready JP: deterministic checks, JavaScript port.
 *
 * The definition of record is the Python module
 * agent_ready_lab/checks.py (weights, thresholds and wording). This
 * file is a port: same item ids, same weights (general 60 +
 * Japanese-specific 40 = 100), same scoring rule
 * (score = round(100 * earned / applicable weight); items that cannot
 * be judged are excluded from the denominator, never guessed).
 *
 * Exposes window.AgentReadyJP in the browser and module.exports under
 * Node (for syntax/logic checks of the pure functions).
 */
(function (global) {
  "use strict";

  // ---------------------------------------------------------------- tokens
  function isCJK(cp) {
    return (cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x3400 && cp <= 0x4dbf) ||
           (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff) ||
           (cp >= 0xff01 && cp <= 0xff60) || (cp >= 0x20000 && cp <= 0x2a6df);
  }

  function estimateTokens(text) {
    let tokens = 0, run = 0;
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (isCJK(cp)) {
        if (run) { tokens += Math.ceil(run / 4); run = 0; }
        tokens += 1;
      } else if (/\s/.test(ch)) {
        if (run) { tokens += Math.ceil(run / 4); run = 0; }
      } else {
        run += 1;
      }
    }
    if (run) tokens += Math.ceil(run / 4);
    return tokens;
  }

  function kanaRatio(text) {
    if (!text) return 0;
    let kana = 0, n = 0;
    for (const ch of text) {
      n += 1;
      const cp = ch.codePointAt(0);
      if (cp >= 0x3040 && cp <= 0x30ff) kana += 1;
    }
    return n ? kana / n : 0;
  }

  // ---------------------------------------------------------------- robots
  const AI_BOTS = ["GPTBot", "ChatGPT-User", "OAI-SearchBot", "ClaudeBot",
    "Claude-User", "anthropic-ai", "Google-Extended", "PerplexityBot", "CCBot",
    "Meta-ExternalAgent", "Applebot-Extended", "cohere-ai", "Amazonbot", "Bytespider"];

  function parseRobots(text) {
    const groups = [];
    let agents = [], rules = [], seenRule = false;
    for (const rawLine of String(text || "").split(/\r?\n/)) {
      const line = rawLine.split("#")[0].trim();
      if (!line || !line.includes(":")) continue;
      const idx = line.indexOf(":");
      const key = line.slice(0, idx).trim().toLowerCase();
      const value = line.slice(idx + 1).trim();
      if (key === "user-agent") {
        if (seenRule) { groups.push([agents, rules]); agents = []; rules = []; seenRule = false; }
        agents.push(value);
      } else if (key === "allow" || key === "disallow") {
        seenRule = true;
        rules.push([key, value]);
      }
    }
    if (agents.length) groups.push([agents, rules]);
    return groups;
  }

  function botBlocked(groups, bot, path) {
    path = path || "/";
    let chosen = null;
    for (const [agents, rules] of groups) {
      if (agents.some(a => a.toLowerCase() === bot.toLowerCase())) { chosen = rules; break; }
    }
    if (!chosen) {
      for (const [agents, rules] of groups) {
        if (agents.some(a => a === "*")) { chosen = rules; break; }
      }
    }
    if (!chosen) return false;
    let bestLen = -1, blocked = false;
    for (const [kind, rulePath] of chosen) {
      if (rulePath === "") continue;
      if (path.startsWith(rulePath) && rulePath.length >= bestLen) {
        if (rulePath.length > bestLen || kind === "allow") {
          bestLen = rulePath.length;
          blocked = kind === "disallow";
        }
      }
    }
    return blocked;
  }

  // ---------------------------------------------------------------- parsing
  const CAPTCHA_PATTERNS = ["recaptcha", "g-recaptcha", "hcaptcha", "h-captcha",
    "challenges.cloudflare.com", "turnstile", "funcaptcha", "arkoselabs", "geetest"];
  const SKIP_TEXT_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG"]);

  function normText(s) { return (s || "").replace(/\s+/g, " ").trim(); }

  function parsePage(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const page = {
      htmlLang: (doc.documentElement.getAttribute("lang") || ""),
      title: doc.title || "",
      meta: {}, headings: [], landmarks: new Set(), links: [], images: [],
      forms: [], ldJsonBlocks: [], ldJsonTypes: [], hasMicrodata: false,
      text: "", captchaMarkers: [],
    };
    doc.querySelectorAll("meta[name], meta[property]").forEach(m => {
      const key = (m.getAttribute("name") || m.getAttribute("property") || "").toLowerCase();
      if (key) page.meta[key] = m.getAttribute("content") || "";
    });
    doc.querySelectorAll("h1,h2,h3,h4,h5,h6").forEach(h => {
      page.headings.push([parseInt(h.tagName[1], 10), normText(h.textContent)]);
    });
    for (const tag of ["header", "nav", "main", "footer", "aside", "article", "section"]) {
      if (doc.querySelector(tag)) page.landmarks.add(tag);
    }
    doc.querySelectorAll("[role]").forEach(el => {
      const role = (el.getAttribute("role") || "").toLowerCase();
      if (["banner", "navigation", "main", "contentinfo"].includes(role)) {
        page.landmarks.add("role:" + role);
      }
    });
    doc.querySelectorAll("a").forEach(a => {
      page.links.push([a.getAttribute("href") || "", normText(a.textContent)]);
    });
    doc.querySelectorAll("img").forEach(img => {
      page.images.push([img.getAttribute("src") || "",
                        img.hasAttribute("alt") ? img.getAttribute("alt") : null]);
    });
    const labelFor = {};
    doc.querySelectorAll("label[for]").forEach(l => {
      labelFor[l.getAttribute("for")] = normText(l.textContent);
    });
    doc.querySelectorAll("form").forEach(form => {
      const fields = [];
      form.querySelectorAll("input, select, textarea").forEach(el => {
        const tag = el.tagName.toLowerCase();
        const fld = {
          tag,
          type: tag === "input" ? (el.getAttribute("type") || "text").toLowerCase() : tag,
          name: el.getAttribute("name") || "",
          id: el.getAttribute("id") || "",
          autocomplete: el.getAttribute("autocomplete") || "",
          inputmode: el.getAttribute("inputmode") || "",
          pattern: el.getAttribute("pattern") || "",
          maxlength: el.getAttribute("maxlength") || "",
          placeholder: el.getAttribute("placeholder") || "",
          ariaLabel: el.getAttribute("aria-label") || "",
          ariaLabelledby: el.getAttribute("aria-labelledby") || "",
          wrappedInLabel: !!el.closest("label"),
          labelText: "",
          options: [],
        };
        if (fld.id && labelFor[fld.id]) fld.labelText = labelFor[fld.id];
        if (tag === "select") {
          el.querySelectorAll("option").forEach(o => fld.options.push(normText(o.textContent)));
        }
        fields.push(fld);
      });
      page.forms.push({ action: form.getAttribute("action") || "",
                        method: form.getAttribute("method") || "", fields });
    });
    doc.querySelectorAll('script[type="application/ld+json"]').forEach(s => {
      const raw = s.textContent || "";
      page.ldJsonBlocks.push(raw);
      try {
        const data = JSON.parse(raw);
        const nodes = Array.isArray(data) ? data : [data];
        for (const node of nodes) {
          if (node && typeof node === "object") {
            const t = node["@type"];
            if (typeof t === "string") page.ldJsonTypes.push(t);
            else if (Array.isArray(t)) page.ldJsonTypes.push(...t.filter(x => typeof x === "string"));
            if (Array.isArray(node["@graph"])) {
              for (const sub of node["@graph"]) {
                if (sub && typeof sub["@type"] === "string") page.ldJsonTypes.push(sub["@type"]);
              }
            }
          }
        }
      } catch (e) { /* invalid JSON-LD: counted in the check */ }
    });
    page.hasMicrodata = !!doc.querySelector("[itemscope]");
    const outer = doc.documentElement.outerHTML.toLowerCase();
    for (const marker of CAPTCHA_PATTERNS) {
      if (outer.includes(marker) && !page.captchaMarkers.includes(marker)) {
        page.captchaMarkers.push(marker);
      }
    }
    const parts = [];
    if (page.title) parts.push(page.title);
    const walker = doc.createTreeWalker(doc.body || doc.documentElement,
      NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          let el = node.parentElement;
          while (el) {
            if (SKIP_TEXT_TAGS.has(el.tagName)) return NodeFilter.FILTER_REJECT;
            el = el.parentElement;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      });
    let node;
    while ((node = walker.nextNode())) parts.push(node.nodeValue);
    page.text = parts.join(" ").replace(/\s+/g, " ").trim();
    page.allFields = page.forms.flatMap(f => f.fields);
    return page;
  }

  // ---------------------------------------------------------------- checks
  const PASS = "pass", PARTIAL = "partial", FAIL = "fail", UNKNOWN = "unknown";

  function item(id, name, category, weight, status, fraction, detail, feedback) {
    return { id, name, category, weight, status, fraction,
             points: fraction === null ? 0 : Math.round(weight * fraction * 100) / 100,
             detail, feedback };
  }
  function statusFor(frac) { return frac >= 0.99 ? PASS : (frac <= 0 ? FAIL : PARTIAL); }

  const EXCLUDED_TYPES = new Set(["hidden", "submit", "button", "reset", "image"]);
  const PERSONAL_HINT = /(name|mail|tel|phone|address|zip|postal|氏名|名前|住所|電話|郵便)/i;
  function userFields(page) { return page.allFields.filter(f => !EXCLUDED_TYPES.has(f.type)); }
  function hasLabel(f) { return !!(f.labelText || f.wrappedInLabel || f.ariaLabel || f.ariaLabelledby); }

  function checkLlmsTxt(ctx) {
    const r = ctx.llms;
    if (r.error || r.status === null || r.status === undefined) {
      return item("G1", "llms.txt の有無", "general", 8, UNKNOWN, null,
        "llms.txt を取得できませんでした", "取得エラーのため判定できませんでした。");
    }
    const body = (r.text || "").trim();
    const head = body.slice(0, 200).toLowerCase();
    const looksHtml = head.startsWith("<!doctype") || head.includes("<html");
    if (r.status >= 200 && r.status < 300 && body.length >= 50 && !looksHtml) {
      return item("G1", "llms.txt の有無", "general", 8, PASS, 1.0,
        `/llms.txt が存在します（${body.length} 文字）`,
        "llms.txt が用意されています。内容が主要ページを網羅しているか定期的に見直してください。");
    }
    if (r.status >= 200 && r.status < 300) {
      return item("G1", "llms.txt の有無", "general", 8, PARTIAL, 0.3,
        "/llms.txt は応答しますが、中身が短いか HTML のようです",
        "llms.txt にはサイト概要と主要ページへのリンクをテキストで書いてください。");
    }
    if (r.status === 404) {
      return item("G1", "llms.txt の有無", "general", 8, FAIL, 0.0,
        "/llms.txt がありません（404）",
        "llms.txt を置くと、エージェントがサイト構造を最初に把握できます。このアプリの生成機能で下書きを作れます。");
    }
    return item("G1", "llms.txt の有無", "general", 8, UNKNOWN, null,
      `/llms.txt の応答が HTTP ${r.status} でした`, "取得結果が不確定なため判定できませんでした。");
  }

  function checkRobotsAi(ctx) {
    const r = ctx.robots;
    if (r.error || r.status === null || r.status === undefined) {
      return item("G2", "robots.txt の AI クローラー方針", "general", 8, UNKNOWN, null,
        "robots.txt を取得できませんでした", "取得エラーのため判定できませんでした。");
    }
    if (r.status === 404) {
      return item("G2", "robots.txt の AI クローラー方針", "general", 8, PARTIAL, 0.5,
        "robots.txt がありません。AI クローラーは拒否されていませんが、方針の明示もありません",
        "robots.txt に AI クローラー（GPTBot、ClaudeBot 等）への方針を明記すると、意図しない拒否や無制限な取得を避けられます。");
    }
    const groups = parseRobots(r.text || "");
    const blocked = AI_BOTS.filter(b => botBlocked(groups, b));
    const allowed = AI_BOTS.length - blocked.length;
    const frac = allowed / AI_BOTS.length;
    let detail = `AI クローラー ${AI_BOTS.length} 種中 ${allowed} 種がトップページを取得可能`;
    if (blocked.length) detail += `。拒否されているもの: ${blocked.join(", ")}`;
    const fb = frac === 1.0
      ? "主要な AI クローラーが拒否されていません。"
      : frac > 0
        ? "一部の AI クローラーが拒否されています。エージェント経由の流入を取りたいページでは許可を検討してください。"
        : "主要な AI クローラーが全て拒否されています。エージェントはこのサイトの内容を取得できません。";
    return item("G2", "robots.txt の AI クローラー方針", "general", 8, statusFor(frac), frac, detail, fb);
  }

  function checkStructuredData(ctx) {
    const blocks = ctx.page.ldJsonBlocks;
    let valid = 0;
    for (const raw of blocks) { try { JSON.parse(raw); valid += 1; } catch (e) {} }
    const types = [...new Set(ctx.page.ldJsonTypes)].sort();
    if (valid) {
      return item("G3", "構造化データ（JSON-LD 等）", "general", 7, PASS, 1.0,
        `JSON-LD が ${valid} 件あり、型は ${types.length ? types.join(", ") : "（@type なし）"}`,
        "構造化データがあります。商品・料金・営業時間など、エージェントが判断に使う事実を型付きで増やすとさらに有効です。");
    }
    if (blocks.length) {
      return item("G3", "構造化データ（JSON-LD 等）", "general", 7, PARTIAL, 0.4,
        `JSON-LD ブロックは ${blocks.length} 件ありますが JSON として解釈できません`,
        "JSON-LD の構文エラーを直してください。壊れた構造化データは無いものとして扱われます。");
    }
    if (ctx.page.hasMicrodata) {
      return item("G3", "構造化データ（JSON-LD 等）", "general", 7, PARTIAL, 0.5,
        "microdata はありますが JSON-LD はありません",
        "JSON-LD 形式でも併記すると、エージェント側のパーサが拾いやすくなります。");
    }
    return item("G3", "構造化データ（JSON-LD 等）", "general", 7, FAIL, 0.0,
      "構造化データが見つかりません",
      "Organization、Product、FAQPage など、ページの事実を JSON-LD で書くと、エージェントが推測ではなくデータとして読めます。");
  }

  function checkSemanticHtml(ctx) {
    const p = ctx.page;
    const h1s = p.headings.filter(([lv]) => lv === 1);
    const subH1 = h1s.length === 1 ? 1.0 : (h1s.length > 1 ? 0.7 : 0.0);
    let subOrder;
    if (!p.headings.length) subOrder = 0.0;
    else {
      let skips = 0, prev = 0;
      for (const [lv] of p.headings) {
        if (prev && lv > prev + 1) skips += 1;
        prev = lv;
      }
      subOrder = skips === 0 ? 1.0 : 0.5;
    }
    const core = ["header", "nav", "main", "footer"];
    const found = core.filter(lm => p.landmarks.has(lm) || p.landmarks.has("role:" + lm) ||
      (lm === "header" && p.landmarks.has("role:banner")) ||
      (lm === "nav" && p.landmarks.has("role:navigation")) ||
      (lm === "footer" && p.landmarks.has("role:contentinfo")));
    const subLand = found.length / core.length;
    let subAlt, altNote;
    if (p.images.length) {
      const withAlt = p.images.filter(([, alt]) => alt !== null).length;
      subAlt = withAlt / p.images.length;
      altNote = `画像 ${p.images.length} 件中 alt 属性あり ${withAlt} 件`;
    } else { subAlt = 1.0; altNote = "画像なし"; }
    const frac = Math.round(((subH1 + subOrder + subLand + subAlt) / 4) * 1000) / 1000;
    const detail = `h1 は ${h1s.length} 件、見出し階層の飛び ${subOrder < 1 ? "あり" : "なし"}、ランドマーク ${found.length}/4（${found.length ? [...found].sort().join(", ") : "なし"}）、${altNote}`;
    const fb = frac >= 0.99
      ? "見出しとランドマークの構造が素直で、エージェントが本文の区切りを追えます。"
      : "見出し構造・ランドマーク・alt のいずれかに欠けがあります。h1 は 1 件にし、header/nav/main/footer を要素で書き、画像には alt を付けてください。";
    return item("G4", "セマンティック HTML（見出し・ランドマーク・alt）", "general", 8,
      statusFor(frac), frac, detail, fb);
  }

  function checkMetaOgp(ctx) {
    const meta = ctx.page.meta;
    const desc = (meta["description"] || "").trim();
    let frac = 0; const parts = [];
    if (desc.length >= 30) { frac += 0.5; parts.push("meta description あり"); }
    else if (desc) { frac += 0.25; parts.push("meta description は短い"); }
    else parts.push("meta description なし");
    if (meta["og:title"]) { frac += 0.2; parts.push("og:title あり"); }
    if (meta["og:description"]) { frac += 0.2; parts.push("og:description あり"); }
    if (meta["og:image"] || meta["twitter:card"]) { frac += 0.1; parts.push("og:image / twitter:card あり"); }
    frac = Math.round(frac * 1000) / 1000;
    const fb = frac >= 0.99
      ? "ページの要約がメタ情報として揃っています。"
      : "meta description と OGP を揃えてください。エージェントはこの要約をページの代表として使います。";
    return item("G5", "meta description / OGP", "general", 5, statusFor(frac), frac, parts.join("、"), fb);
  }

  function checkSitemap(ctx) {
    if (ctx.sitemap === "found") {
      return item("G6", "サイトマップ", "general", 4, PASS, 1.0,
        ctx.sitemapDetail || "サイトマップが取得できます",
        "サイトマップがあります。主要ページの追加・削除に合わせて更新してください。");
    }
    if (ctx.sitemap === "absent") {
      return item("G6", "サイトマップ", "general", 4, FAIL, 0.0,
        ctx.sitemapDetail || "サイトマップが見つかりません",
        "sitemap.xml を置き、robots.txt に Sitemap: 行を書くと、エージェントが全ページを列挙できます。");
    }
    return item("G6", "サイトマップ", "general", 4, UNKNOWN, null,
      ctx.sitemapDetail || "サイトマップの取得に失敗しました", "取得エラーのため判定できませんでした。");
  }

  function checkFormLabels(ctx) {
    const fields = userFields(ctx.page);
    if (!fields.length) {
      return item("G7", "フォームの label と autocomplete", "general", 6, UNKNOWN, null,
        "このページにフォーム項目がありません", "フォームが無いページでは判定できません。");
    }
    const labelRate = fields.filter(hasLabel).length / fields.length;
    const personal = fields.filter(f => ["email", "tel"].includes(f.type) || f.autocomplete ||
      PERSONAL_HINT.test(`${f.name} ${f.id} ${f.labelText} ${f.placeholder}`));
    let frac, detail;
    if (personal.length) {
      const acRate = personal.filter(f => f.autocomplete).length / personal.length;
      frac = 0.6 * labelRate + 0.4 * acRate;
      detail = `項目 ${fields.length} 件中 label あり ${Math.round(labelRate * fields.length)} 件、個人情報系 ${personal.length} 件中 autocomplete あり ${Math.round(acRate * personal.length)} 件`;
    } else {
      frac = labelRate;
      detail = `項目 ${fields.length} 件中 label あり ${Math.round(labelRate * fields.length)} 件（autocomplete 対象の項目なし）`;
    }
    frac = Math.round(frac * 1000) / 1000;
    const fb = frac >= 0.99
      ? "フォーム項目に label と autocomplete が付いています。"
      : "label の無い項目はエージェントが意味を推測するしかありません。全項目に label を付け、氏名・メール・電話・住所には autocomplete を付けてください。";
    return item("G7", "フォームの label と autocomplete", "general", 6, statusFor(frac), frac, detail, fb);
  }

  function checkCaptcha(ctx) {
    const markers = ctx.page.captchaMarkers;
    if (markers.length) {
      return item("G8", "CAPTCHA の存在（一般）", "general", 4, FAIL, 0.0,
        `CAPTCHA の痕跡があります: ${markers.join(", ")}`,
        "CAPTCHA は人間向けの障壁で、正規のエージェントも止めます。API やエージェント向け経路の併設を検討してください。");
    }
    return item("G8", "CAPTCHA の存在（一般）", "general", 4, PASS, 1.0,
      "初期 HTML に CAPTCHA の痕跡はありません",
      "このページ自体には CAPTCHA の障壁はありません（送信先までは見ていません）。");
  }

  function checkContentInHtml(ctx) {
    const n = [...ctx.page.text].length;
    let frac;
    if (n >= 2000) frac = 1.0; else if (n >= 800) frac = 0.7;
    else if (n >= 300) frac = 0.45; else if (n >= 80) frac = 0.2; else frac = 0.0;
    const fb = frac >= 0.99
      ? "本文が初期 HTML に含まれており、JS を実行しないエージェントでも読めます。"
      : "初期 HTML の本文が少なく、JavaScript の実行が前提のページに見えます。サーバー側で本文を HTML に含める（SSR/静的化）と、エージェントがそのまま読めます。";
    return item("G9", "初期 HTML に本文が含まれるか（JS 必須度）", "general", 5,
      statusFor(frac), frac, `初期 HTML から抽出できた本文テキストは ${n} 文字です`, fb);
  }

  function tokenEfficiency(ctx) {
    const htmlTokens = estimateTokens(ctx.mainText);
    const textTokens = estimateTokens(ctx.page.text);
    if (textTokens < 10) return [Infinity, htmlTokens, textTokens];
    return [htmlTokens / textTokens, htmlTokens, textTokens];
  }

  function checkTokenEfficiency(ctx) {
    const [ratio, htmlTokens, textTokens] = tokenEfficiency(ctx);
    if (!isFinite(ratio)) {
      return item("G10", "トークン効率（agent tax の代理指標）", "general", 5, FAIL, 0.0,
        `本文の推定トークン数が ${textTokens} しかなく、効率を計算できません（HTML 全体は約 ${htmlTokens} トークン）`,
        "本文が HTML にほぼ含まれていません。まず本文を初期 HTML に含めてください。");
    }
    let frac;
    if (ratio <= 3) frac = 1.0; else if (ratio <= 6) frac = 0.7;
    else if (ratio <= 10) frac = 0.45; else if (ratio <= 20) frac = 0.2; else frac = 0.05;
    const detail = `HTML 全体 約${htmlTokens} トークン ÷ 抽出本文 約${textTokens} トークン = ${ratio.toFixed(1)} 倍（算出方法: CJK 1 文字 = 1 トークン、その他の連続文字は 4 文字 = 1 トークンとする概算。エージェントが本文を読むために支払うオーバーヘッドの代理指標）`;
    const fb = frac >= 0.99
      ? "本文に対するオーバーヘッドが小さい構成です。"
      : "本文に比べて HTML 全体が大きく、エージェントは読む量の割に費用がかかります。不要なスクリプトや重複マークアップの削減、本文の静的化が効きます。";
    return item("G10", "トークン効率（agent tax の代理指標）", "general", 5, statusFor(frac), frac, detail, fb);
  }

  // ------------------------------------------------------------ Japanese
  function isJapanesePage(ctx) { return kanaRatio(ctx.page.text) >= 0.02; }

  function checkLangJa(ctx) {
    if (!isJapanesePage(ctx)) {
      return item("J1", "lang=\"ja\" 宣言", "japanese", 5, UNKNOWN, null,
        "本文が日本語中心ではないため、この項目は判定しません", "日本語ページでないため判定対象外です。");
    }
    const lang = (ctx.page.htmlLang || "").trim().toLowerCase();
    if (lang.startsWith("ja")) {
      return item("J1", "lang=\"ja\" 宣言", "japanese", 5, PASS, 1.0,
        `<html lang="${ctx.page.htmlLang}"> が宣言されています`, "言語宣言があります。");
    }
    if (!lang) {
      return item("J1", "lang=\"ja\" 宣言", "japanese", 5, FAIL, 0.0,
        "html 要素に lang 属性がありません。本文は日本語です",
        "<html lang=\"ja\"> を付けると、エージェントが言語を誤認しません。");
    }
    return item("J1", "lang=\"ja\" 宣言", "japanese", 5, PARTIAL, 0.2,
      `lang は "${ctx.page.htmlLang}" ですが本文は日本語です`,
      "本文の言語と lang 宣言が一致していません。lang=\"ja\" に直してください。");
  }

  function checkCharset(ctx) {
    const declared = (ctx.declaredCharset || "").trim().toLowerCase();
    let frac, note;
    if (declared === "utf-8" || declared === "utf8") { frac = 1.0; note = "UTF-8 が宣言されています"; }
    else if (["shift_jis", "shift-jis", "sjis", "windows-31j", "euc-jp", "iso-2022-jp"].includes(declared)) {
      frac = 0.3; note = `文字コードは ${declared}（レガシー）です`;
    } else if (!declared) { frac = 0.5; note = "文字コードの宣言が見つかりません"; }
    else { frac = 0.6; note = `文字コードは ${declared} です`; }
    const fb = frac === 1.0
      ? "文字コードは UTF-8 で、エージェントがそのまま読めます。"
      : `${note}。UTF-8 に統一すると、エージェント側の文字化けと誤読が減ります。`;
    return item("J2", "文字コード（UTF-8 か）", "japanese", 5, statusFor(frac), frac, note, fb);
  }

  const NAME_HINT = /(氏名|名前|お名前|フルネーム|(^|[^a-z])name)/i;
  const FURIGANA_HINT = /(ふりがな|フリガナ|furigana|kana|カナ)/i;
  const POSTAL_HINT = /(郵便|〒|zip|postal)/i;
  const ADDRESS_HINT = /(住所|address|都道府県)/i;
  const PREFECTURES = ["北海道","青森","岩手","宮城","秋田","山形","福島","茨城","栃木","群馬",
    "埼玉","千葉","東京","神奈川","新潟","富山","石川","福井","山梨","長野","岐阜","静岡","愛知",
    "三重","滋賀","京都","大阪","兵庫","奈良","和歌山","鳥取","島根","岡山","広島","山口","徳島",
    "香川","愛媛","高知","福岡","佐賀","長崎","熊本","大分","宮崎","鹿児島","沖縄"];
  function fieldText(f) { return `${f.name} ${f.id} ${f.labelText} ${f.placeholder}`; }

  function checkJpForms(ctx) {
    const fields = userFields(ctx.page);
    if (!fields.length) {
      return item("J3", "フォームの日本語特有の障壁", "japanese", 10, UNKNOWN, null,
        "このページにフォーム項目がありません", "フォームが無いページでは判定できません。");
    }
    const subs = [], notes = [];
    const nameFields = fields.filter(f => NAME_HINT.test(fieldText(f)) && !FURIGANA_HINT.test(fieldText(f)));
    if (nameFields.length) {
      const furi = fields.filter(f => FURIGANA_HINT.test(fieldText(f)));
      subs.push(["ふりがな欄", furi.length > 0]);
      notes.push("ふりがな欄" + (furi.length ? "あり" : "なし（氏名欄はある）"));
    }
    const postal = fields.filter(f => POSTAL_HINT.test(fieldText(f)));
    const address = fields.filter(f => ADDRESS_HINT.test(fieldText(f)));
    if (postal.length || address.length) {
      let ok = false;
      if (postal.length >= 2) { ok = true; notes.push("郵便番号は分割入力"); }
      else if (postal.length) {
        const f0 = postal[0];
        ok = f0.inputmode === "numeric" || !!f0.pattern || ["7", "8", "9"].includes(f0.maxlength);
        notes.push("郵便番号欄の数値入力指定" + (ok ? "あり" : "なし"));
      }
      subs.push(["郵便番号の構造", ok]);
      let prefSelect = null;
      for (const f of fields) {
        if (f.tag === "select" && f.options.filter(o => PREFECTURES.some(p => o.includes(p))).length >= 10) {
          prefSelect = f;
        }
      }
      const okPref = !!prefSelect || fields.some(f => fieldText(f).includes("都道府県") || /pref/i.test(fieldText(f)));
      subs.push(["都道府県の構造化", okPref]);
      notes.push("都道府県は" + (prefSelect ? "選択式（構造化）" : okPref ? "専用欄あり" : "自由入力または不在"));
    }
    const tel = fields.filter(f => f.type === "tel" || /(tel|phone|電話)/i.test(fieldText(f)));
    const email = fields.filter(f => f.type === "email" || /(e-?mail|メール)/i.test(fieldText(f)));
    if (tel.length || email.length) {
      const ok = tel.some(f => ["numeric", "tel", "email"].includes(f.inputmode) || f.pattern) ||
                 email.some(f => f.type === "email" || f.inputmode === "email");
      subs.push(["全角/半角の入力制約の指定", ok]);
      notes.push("inputmode / pattern / type=email による入力制約" + (ok ? "あり" : "なし"));
    }
    if (!subs.length) {
      return item("J3", "フォームの日本語特有の障壁", "japanese", 10, UNKNOWN, null,
        "フォームはありますが、氏名・住所・電話など日本語特有の判定対象になる項目がありません",
        "検索欄だけのフォームなどでは判定できません。");
    }
    const frac = Math.round((subs.filter(([, ok]) => ok).length / subs.length) * 1000) / 1000;
    const fb = frac >= 0.99
      ? "日本語フォームの要点（ふりがな、郵便番号、都道府県、入力制約）が揃っています。"
      : "日本語のフォームでエージェントが詰まりやすい点が残っています。ふりがな欄の分離、郵便番号への inputmode=\"numeric\"、都道府県の選択式、電話・メールへの入力制約の指定が有効です。";
    return item("J3", "フォームの日本語特有の障壁", "japanese", 10, statusFor(frac), frac, notes.join("、"), fb);
  }

  const JP_CAPTCHA_PATTERNS = ["画像に表示されている文字", "画像の文字を入力", "ひらがなで入力", "文字認証", "画像認証"];

  function checkJpCaptcha(ctx) {
    const haystack = ctx.page.text + "\n" + ctx.mainText;
    const hits = JP_CAPTCHA_PATTERNS.filter(pat => haystack.includes(pat));
    if (hits.length) {
      return item("J4", "日本語 CAPTCHA の不在", "japanese", 4, FAIL, 0.0,
        `日本語 CAPTCHA の兆候があります: ${hits.join(", ")}`,
        "ひらがな入力などを求める日本語 CAPTCHA は、海外製を含む多くのエージェントが処理できません。");
    }
    return item("J4", "日本語 CAPTCHA の不在", "japanese", 4, PASS, 1.0,
      "日本語 CAPTCHA の兆候は見つかりません",
      "このページには日本語 CAPTCHA の障壁は見当たりません（静的 HTML の範囲）。");
  }

  function checkImageText(ctx) {
    const m = ctx.page.images.length;
    const n = [...ctx.page.text].length;
    if (m === 0) {
      return item("J5", "画像内テキスト依存の低さ", "japanese", 5, PASS, 1.0,
        "画像がなく、本文はテキストで提供されています", "テキストで読める構成です。");
    }
    const per = n / m;
    let frac;
    if (per >= 500) frac = 1.0; else if (per >= 200) frac = 0.7;
    else if (per >= 80) frac = 0.45; else if (per >= 30) frac = 0.2; else frac = 0.05;
    const detail = `画像 ${m} 件に対して本文テキスト ${n} 文字（1 画像あたり ${per.toFixed(0)} 文字）。画像の中にしか無い文字はエージェントが読めないため、その依存の強さの代理指標です（兆候であり断定ではありません）`;
    const fb = frac >= 0.99
      ? "画像への依存が低く、情報がテキストで届いています。"
      : "画像の量に対してテキストが少なく、バナーや図の中にだけ書かれた情報が多い可能性があります。重要な文字情報は本文テキストにも併記してください。";
    return item("J5", "画像内テキスト依存の低さ", "japanese", 5, statusFor(frac), frac, detail, fb);
  }

  function countMatches(re, s) { return (s.match(re) || []).length; }

  function checkDatetimeReadability(ctx) {
    const text = ctx.page.text;
    const iso = countMatches(/\d{4}-\d{2}-\d{2}|\d{4}\/\d{1,2}\/\d{1,2}/g, text);
    const jp = countMatches(/\d{4}年\d{1,2}月\d{1,2}日/g, text);
    const era = countMatches(/(令和|平成|昭和)\s*\d{1,2}年\d{1,2}月\d{1,2}日/g, text);
    const timeTags = countMatches(/<time[^>]+datetime\s*=/gi, ctx.mainText);
    const phonesText = countMatches(/0\d{1,4}-\d{1,4}-\d{4}|\+81[-\s]?\d{1,4}[-\s]?\d{1,4}[-\s]?\d{4}|0\d{9,10}/g, text);
    const telLinks = countMatches(/href\s*=\s*["']tel:/gi, ctx.mainText);
    const totalDates = iso + jp + era;
    const parts = [], notes = [];
    if (totalDates) {
      const friendly = Math.min(totalDates, iso + timeTags);
      parts.push(friendly / totalDates);
      notes.push(`日付 ${totalDates} 件中、機械可読（ISO 形式または time 要素の datetime）${friendly} 件（和暦 ${era} 件、和式表記 ${jp} 件）`);
    }
    const totalPhones = phonesText + telLinks;
    if (totalPhones) {
      const intl = countMatches(/\+81/g, text);
      const friendlyP = Math.min(totalPhones, telLinks + intl);
      parts.push(friendlyP / totalPhones);
      notes.push(`電話番号 ${totalPhones} 件中、tel: リンクまたは国際形式 ${friendlyP} 件`);
    }
    if (!parts.length) {
      return item("J6", "日付・電話番号の機械可読性", "japanese", 6, UNKNOWN, null,
        "本文に日付・電話番号が見当たらないため判定できません", "対象が無いため判定できません。");
    }
    const frac = Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 1000) / 1000;
    const fb = frac >= 0.99
      ? "日付と電話番号が機械可読な形で書かれています。"
      : "日付は <time datetime=\"2026-12-07\"> のように ISO 形式を併記し、電話番号は tel: リンクか +81 形式にすると、エージェントが和暦や表記ゆれで誤読しません。";
    return item("J6", "日付・電話番号の機械可読性", "japanese", 6, statusFor(frac), frac, notes.join("、"), fb);
  }

  const COMMERCE_HINTS = ["カート", "ショッピング", "購入する", "お買い物", "checkout", "add-to-cart", "shopping-cart", "商品一覧"];
  const COMMERCE_TYPES = new Set(["Product", "Offer", "OnlineStore", "Store", "ProductGroup"]);

  function checkCommercePages(ctx) {
    const isCommerce = COMMERCE_HINTS.some(h => ctx.page.text.includes(h) || ctx.mainText.includes(h)) ||
      ctx.page.ldJsonTypes.some(t => COMMERCE_TYPES.has(t));
    if (!isCommerce) {
      return item("J7", "日本 EC 必須ページへの導線（特商法等）", "japanese", 5, UNKNOWN, null,
        "コマースサイトの兆候がないため、この項目は判定しません", "EC サイトでないため判定対象外です。");
    }
    const blob = ctx.page.links.map(([href, label]) => `${href} ${label}`).join("\n");
    const hasTokushoho = blob.includes("特定商取引法") || blob.includes("特商法");
    const hasPrivacy = blob.includes("プライバシーポリシー") || blob.includes("プライバシー");
    const hasContact = blob.includes("お問い合わせ") || /contact/i.test(blob);
    const hasReturns = blob.includes("返品") || blob.includes("返金");
    const frac = Math.round(((hasTokushoho ? 0.5 : 0) + (hasPrivacy ? 0.2 : 0) +
      (hasContact ? 0.2 : 0) + (hasReturns ? 0.1 : 0)) * 1000) / 1000;
    const found = [["特定商取引法", hasTokushoho], ["プライバシーポリシー", hasPrivacy],
      ["お問い合わせ", hasContact], ["返品・返金", hasReturns]].filter(([, ok]) => ok).map(([n]) => n);
    const detail = `EC 必須ページへのリンク: ${found.length ? found.join(", ") : "見当たらない"}`;
    const fb = hasTokushoho && frac >= 0.99
      ? "特商法などの必須ページへトップから辿れます。"
      : "特定商取引法に基づく表記のページへのリンクをトップページから辿れる場所に置いてください。エージェントは購入前にこのページで販売条件を確認します。";
    return item("J7", "日本 EC 必須ページへの導線（特商法等）", "japanese", 5, statusFor(frac), frac, detail, fb);
  }

  const ALL_CHECKS = [checkLlmsTxt, checkRobotsAi, checkStructuredData, checkSemanticHtml,
    checkMetaOgp, checkSitemap, checkFormLabels, checkCaptcha, checkContentInHtml,
    checkTokenEfficiency, checkLangJa, checkCharset, checkJpForms, checkJpCaptcha,
    checkImageText, checkDatetimeReadability, checkCommercePages];

  function detectDeclaredCharset(html, headerContentType) {
    let m = /charset=([a-zA-Z0-9_-]+)/i.exec(headerContentType || "");
    if (m) return m[1];
    m = /<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9_-]+)/i.exec(html.slice(0, 4096));
    return m ? m[1] : "";
  }

  /* Run the full check set.
   * parts: { html, robotsStatus, robotsText, llmsStatus, llmsText,
   *          sitemap: "found"|"absent"|"unknown", sitemapDetail,
   *          declaredCharset }
   */
  function diagnoseParts(parts) {
    const page = parsePage(parts.html);
    const ctx = {
      page,
      mainText: parts.html,
      declaredCharset: parts.declaredCharset !== undefined
        ? parts.declaredCharset : detectDeclaredCharset(parts.html, ""),
      robots: { status: parts.robotsStatus === undefined ? null : parts.robotsStatus,
                text: parts.robotsText || "", error: parts.robotsError || "" },
      llms: { status: parts.llmsStatus === undefined ? null : parts.llmsStatus,
              text: parts.llmsText || "", error: parts.llmsError || "" },
      sitemap: parts.sitemap || "unknown",
      sitemapDetail: parts.sitemapDetail || "",
    };
    const items = ALL_CHECKS.map(fn => fn(ctx));
    const applicable = items.filter(i => i.fraction !== null);
    const applicableWeight = applicable.reduce((s, i) => s + i.weight, 0);
    const earned = Math.round(applicable.reduce((s, i) => s + i.points, 0) * 100) / 100;
    const score = applicableWeight ? Math.round(100 * earned / applicableWeight) : null;
    return { score, earned, applicableWeight, items, page };
  }

  // ------------------------------------------------------- llms.txt draft
  const REQUIRED_LINK_HINTS = [
    ["特定商取引法に基づく表記", ["特定商取引法", "特商法"]],
    ["プライバシーポリシー", ["プライバシーポリシー", "プライバシー", "個人情報"]],
    ["利用規約", ["利用規約"]],
    ["お問い合わせ", ["お問い合わせ", "contact"]],
    ["会社概要・運営者情報", ["会社概要", "運営会社", "about"]],
    ["返品・返金について", ["返品", "返金"]],
    ["FAQ・ヘルプ", ["faq", "ヘルプ", "よくある質問"]],
  ];

  function buildLlmsDraft(url, page) {
    let name = (page.meta["og:site_name"] || "").trim();
    if (!name) {
      const title = (page.title || "").trim();
      if (!title) name = "(タイトルなし)";
      else {
        let parts = [title];
        for (const sep of ["｜", "|", " - ", " – ", "／", "»"]) {
          if (title.includes(sep)) { parts = title.split(sep).map(s => s.trim()).filter(Boolean); break; }
        }
        if (parts.length > 1) {
          const h1s = new Set(page.headings.filter(([lv]) => lv === 1).map(([, t]) => t.trim()));
          name = parts.find(p => h1s.has(p)) || parts[0];
        } else name = title;
      }
    }
    let desc = (page.meta["description"] || "").trim() || (page.meta["og:description"] || "").trim();
    if (!desc) {
      const t = page.text.trim();
      desc = t.length > 160 ? t.slice(0, 160) + "…" : t;
    }
    const lines = [];
    lines.push("<!-- 自動生成された下書きです。内容を確認し、不要なリンクを除いてから /llms.txt として公開してください。生成元: agent-ready-jp-lab -->");
    lines.push(`# ${name}`);
    lines.push("");
    lines.push(`> ${desc}`);
    lines.push("");
    lines.push(`トップページ: ${url}`);
    lines.push("");
    const sections = page.headings.filter(([, t]) => t);
    if (sections.length) {
      lines.push("## 主要セクション（見出しより）");
      for (const [, t] of sections.slice(0, 20)) lines.push(`- ${t}`);
      lines.push("");
    }
    const base = new URL(url);
    const seen = new Set();
    const navLinks = [];
    for (const [href, label] of page.links) {
      if (!label || !href) continue;
      let joined;
      try { joined = new URL(href, url); } catch (e) { continue; }
      if (joined.origin !== base.origin) continue;
      const key = joined.href;
      if (seen.has(key) || key === url) continue;
      seen.add(key);
      navLinks.push([label, key]);
    }
    if (navLinks.length) {
      lines.push("## 主要リンク");
      for (const [label, joined] of navLinks.slice(0, 30)) lines.push(`- [${label}](${joined})`);
      lines.push("");
    }
    const required = [];
    for (const [title, hints] of REQUIRED_LINK_HINTS) {
      for (const [href, label] of page.links) {
        if (hints.some(h => label.includes(h))) {
          required.push([title, new URL(href, url).href]);
          break;
        }
      }
    }
    if (required.length) {
      lines.push("## 必須情報・連絡先");
      for (const [title, joined] of required) lines.push(`- [${title}](${joined})`);
      lines.push("");
    }
    const types = [...new Set(page.ldJsonTypes)].sort();
    if (types.length) {
      lines.push("## 構造化データで宣言されている情報");
      lines.push(`- ${types.join(", ")}`);
      lines.push("");
    }
    return lines.join("\n").replace(/\s+$/, "") + "\n";
  }

  const api = { estimateTokens, kanaRatio, parseRobots, botBlocked, parsePage,
                diagnoseParts, buildLlmsDraft, AI_BOTS };
  global.AgentReadyJP = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
