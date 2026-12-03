// "Humanity layer": pure, no network, no storage. Runs AFTER the crisis layer (engine.handle checks crisis first).
// - state detection (rushed / calm / shock) with smoothing + hysteresis; explicit user requests win; crisis overrides all.
// - conversation stage tracking (opening, exploring, reframing, choosing, closing).
// - verbatim quoting of the user's own words (session memory only – NEVER persisted).
// - gender-aware addressing (m / f / n=neutral slash forms) and reply composition: reflect -> validate -> one open question.
(function (root) {
  const isNode = typeof module !== "undefined";
  const BB = isNode ? require("./safety.js") : root.BB;
  const STATES = ["rushed", "calm", "shock"];
  const HSTAGES = ["opening", "exploring", "reframing", "choosing", "closing"];
  const has = (t, list) => list.some(k => t.includes(k));
  const lower = s => String(s || "").toLowerCase().replace(/[\u0591-\u05C7]/g, "");
  const wordsOf = s => String(s || "").trim().split(/\s+/).filter(Boolean);

  // ---------------- signals ----------------
  const URGENT = ["דחוף", "עכשיו", "מהר", "תכלס", "תכל'ס", "תכל׳ס", "בקצרה", "אין לי זמן", "יאללה", "נו כבר", "שורה תחתונה", "בלי חפירות", "קצר ולעניין"];
  const PROFANE = ["זין", "חרא", "כוס ", "מזדיין", "תזדיין", "שיזדיין", "שיט", "fuck", "wtf", "מניאק", "בן זונה", "יא זבל", "סתום", "מטומטם", "מטומטמת", "דפוק", "דפוקה", "אידיוט", "מפגר", "נמאס לי", "עצבים", "רותח", "רותחת"];
  const OVERWHELM = ["אין לי כוח", "לא מצליח לחשוב", "לא מצליחה לחשוב", "לא מצליח לנשום", "לא מצליחה לנשום", "קורס", "קורסת", "מוצף", "מוצפת", "בהלם", "בשוק", "לא מאמין", "לא מאמינה", "הלב דופק", "רועד", "רועדת", "נתקע לי הראש", "מה קורה לי", "מפורק", "מפורקת", "המום", "המומה", "לא קולט", "לא קולטת", "הכל קורס", "הכול קורס", "הכל עליי", "הכול עליי", "לא יודע מה לעשות עם עצמי", "לא יודעת מה לעשות עם עצמי", "בוכה", "אני לא מתפקד", "אני לא מתפקדת"];
  const REFLECTIVE = ["מה דעתך", "איך אתה רואה", "מה אתה חושב", "מה את חושבת", "מעניין אותי", "ניסיתי לחשוב", "אני מתלבט", "אני מתלבטת"];
  const ASK_SHORT = ["תקצר", "תקצרי", "תהיה קצר", "תהיי קצרה", "תענה קצר", "תעני קצר", "קצר ולעניין", "בקצרה", "בקיצור", "תכלס", "תכל'ס", "תכל׳ס", "ישר לעניין", "בלי חפירות", "אל תחפור", "תפסיק לחפור", "תפסיק לשאול", "בלי שאלות", "שורה תחתונה"];
  const ASK_SLOW = ["לאט לאט", "יותר לאט", "בלי לחץ", "תן לי זמן", "תני לי זמן", "דבר איתי רגיל", "דברי איתי רגיל", "בנחת"];
  function features(raw, ctx) {
    ctx = ctx || {}; const s = String(raw || ""), t = lower(s), w = wordsOf(s), n = w.length;
    const punct = (s.match(/[.,!?;:…]/g) || []).length;
    return {
      n, urgency: has(t, URGENT) ? 1 : 0, profanity: has(" " + t + " ", PROFANE) ? 1 : 0,
      exclaim: /!{2,}|\?{2,}|[!?]{3,}/.test(s) ? 1 : 0, stretch: /(\p{L})\1{2,}/u.test(s) ? 1 : 0,
      overwhelm: has(t, OVERWHELM) ? 1 : 0, ellipsis: /\.{3,}|…/.test(s) ? 1 : 0,
      flood: n >= 45 && punct / n < 0.05 ? 1 : 0,
      whole: n >= 8 && /[.,]/.test(s) && !/!{2,}/.test(s) ? 1 : 0, reflective: has(t, REFLECTIVE) ? 1 : 0,
      short: n > 0 && n <= 4 ? 1 : 0, fast: ctx.gapMs != null && ctx.gapMs < 7000 ? 1 : 0, burst: (ctx.burst || 0) >= 2 ? 1 : 0
    };
  }
  function explicitRequest(raw) {
    const t = lower(raw);
    if (has(t, ASK_SHORT)) return "rushed";
    if (has(t, ASK_SLOW)) return "calm";
    return null;
  }
  // Initial heuristic weights (NOT validated data – to be calibrated).
  function scores(f) {
    return {
      rushed: Math.min(1.5, 1.0 * f.urgency + 0.8 * f.profanity + 0.6 * f.exclaim + 0.3 * f.stretch + 0.4 * f.short * (f.fast || f.burst ? 1 : 0.5) + 0.3 * f.burst),
      shock: Math.min(1.5, 1.0 * f.overwhelm + 0.5 * f.ellipsis + 0.7 * f.flood),
      calm: Math.min(1.5, 0.25 + 0.6 * f.whole + 0.5 * f.reflective)
    };
  }
  // style prior from onboarding: "direct" -> start short & punchy; "calm" -> start calm.
  function prior(style) {
    if (style === "direct") return { rushed: 0.55, calm: 0.35, shock: 0 };
    return { rushed: 0.1, calm: 0.55, shock: 0 };
  }
  function StateTracker(opts) {
    opts = opts || {}; this.style = opts.style || null; this.ema = prior(this.style);
    this.state = this.style === "direct" ? "rushed" : "calm"; this.pending = null; this.pendingN = 0; this.last = null; this.lastAt = null; this.burst = 0; this.override = null;
  }
  StateTracker.prototype.botReplied = function () { this.burst = 0; };
  StateTracker.prototype.update = function (raw, now) {
    const gapMs = this.lastAt != null && now != null ? now - this.lastAt : null; this.lastAt = now; this.burst++;
    const f = features(raw, { gapMs, burst: this.burst }), sc = scores(f), A = 0.45;
    for (const k of STATES) this.ema[k] = (1 - A) * this.ema[k] + A * sc[k];
    const ex = explicitRequest(raw);
    if (ex) { this.override = ex; this.state = ex; this.pending = null; this.pendingN = 0; this.last = { f, sc, explicit: ex }; return this.state; }
    if (this.override) { // an explicit request holds until a strong opposite signal
      const strong = STATES.find(k => k !== this.override && sc[k] >= 1.2);
      if (!strong) { this.last = { f, sc }; return this.state; }
      this.override = null;
    }
    // one strong signal in this message switches at once (even if the smoothed average still lags) and anchors the average
    const strong = STATES.filter(k => sc[k] >= 1.2).sort((x, y) => sc[y] - sc[x])[0];
    if (strong) {
      const other = Math.max(...STATES.filter(k => k !== strong).map(k => this.ema[k]));
      this.ema[strong] = Math.max(this.ema[strong], other + 0.05);
      this.state = strong; this.pending = null; this.pendingN = 0; this.last = { f, sc }; return this.state;
    }
    const cand = STATES.reduce((a, b) => (this.ema[b] > this.ema[a] ? b : a));
    if (cand !== this.state) {
      if (this.ema[cand] - this.ema[this.state] >= 0.15) {
        this.pendingN = this.pending === cand ? this.pendingN + 1 : 1; this.pending = cand;
        if (this.pendingN >= 2) { this.state = cand; this.pending = null; this.pendingN = 0; }      // two messages in a row
      } else { this.pending = null; this.pendingN = 0; }
    } else { this.pending = null; this.pendingN = 0; }
    this.last = { f, sc }; return this.state;
  };

  // ---------------- gender ----------------
  // [m, f, n] – applied only to the bot's own 2nd-person text. n = neutral slash form (app convention, e.g. "את/ה").
  const PAIRS = [
    ["אתה", "את", "את/ה"], ["בוא", "בואי", "בוא/י"], ["תגיד", "תגידי", "תגיד/י"], ["תספר", "תספרי", "תספר/י"], ["ספר", "ספרי", "ספר/י"],
    ["תפרט", "תפרטי", "תפרט/י"], ["תנסה", "תנסי", "תנסה/י"], ["נסה", "נסי", "נסה/י"], ["תבחר", "תבחרי", "תבחר/י"], ["תחשוב", "תחשבי", "תחשוב/י"],
    ["תכתוב", "תכתבי", "תכתוב/י"], ["תן", "תני", "תן/י"], ["שים", "שימי", "שים/י"], ["תרגיש", "תרגישי", "תרגיש/י"], ["תסגור", "תסגרי", "תסגור/י"],
    ["תעשה", "תעשי", "תעשה/י"], ["תדבר", "תדברי", "תדבר/י"], ["תשאל", "תשאלי", "תשאל/י"], ["תחזור", "תחזרי", "תחזור/י"], ["תוכל", "תוכלי", "תוכל/י"],
    ["תצטרך", "תצטרכי", "תצטרך/י"], ["תרצה", "תרצי", "תרצה/י"], ["תמשיך", "תמשיכי", "תמשיך/י"], ["תבין", "תביני", "תבין/י"], ["תחליט", "תחליטי", "תחליט/י"],
    ["תשלח", "תשלחי", "תשלח/י"], ["תזכור", "תזכרי", "תזכור/י"], ["תעזוב", "תעזבי", "תעזוב/י"], ["תחכה", "תחכי", "תחכה/י"], ["תלך", "תלכי", "תלך/י"],
    ["תקבל", "תקבלי", "תקבל/י"], ["תשים", "תשימי", "תשים/י"], ["תכין", "תכיני", "תכין/י"], ["תבדוק", "תבדקי", "תבדוק/י"], ["תרשום", "תרשמי", "תרשום/י"],
    ["תתחיל", "תתחילי", "תתחיל/י"], ["תציע", "תציעי", "תציע/י"], ["תמצא", "תמצאי", "תמצא/י"], ["תשמור", "תשמרי", "תשמור/י"], ["תוריד", "תורידי", "תוריד/י"],
    ["תחזיק", "תחזיקי", "תחזיק/י"], ["תיתן", "תיתני", "תיתן/י"], ["תעצור", "תעצרי", "תעצור/י"], ["תקשיב", "תקשיבי", "תקשיב/י"]
  ];
  // participles/adjectives flipped only right after the pronoun ("אתה מרגיש" -> "את מרגישה"), or after the bot's 2nd-person question words.
  const PART = {
    "מרגיש": ["מרגישה", "מרגיש/ה"], "יודע": ["יודעת", "יודע/ת"], "חושב": ["חושבת", "חושב/ת"], "צריך": ["צריכה", "צריך/ה"], "יכול": ["יכולה", "יכול/ה"],
    "מוכן": ["מוכנה", "מוכן/ה"], "בטוח": ["בטוחה", "בטוח/ה"], "מתגעגע": ["מתגעגעת", "מתגעגע/ת"], "אוהב": ["אוהבת", "אוהב/ת"], "מפחד": ["מפחדת", "מפחד/ת"],
    "כועס": ["כועסת", "כועס/ת"], "מדבר": ["מדברת", "מדבר/ת"], "זוכר": ["זוכרת", "זוכר/ת"], "מבין": ["מבינה", "מבין/ה"], "הולך": ["הולכת", "הולך/ת"],
    "עובד": ["עובדת", "עובד/ת"], "מחפש": ["מחפשת", "מחפש/ת"], "מבקש": ["מבקשת", "מבקש/ת"], "יוצא": ["יוצאת", "יוצא/ת"], "חוזר": ["חוזרת", "חוזר/ת"],
    "מתכוון": ["מתכוונת", "מתכוון/ת"], "לחוץ": ["לחוצה", "לחוץ/ה"], "פגוע": ["פגועה", "פגוע/ה"], "נשאר": ["נשארת", "נשאר/ת"], "שומע": ["שומעת", "שומע/ת"],
    "מסכים": ["מסכימה", "מסכים/ה"], "משווה": ["משווה", "משווה"], "רוצה": ["רוצה", "רוצה"], "עושה": ["עושה", "עושה"], "נהנה": ["נהנית", "נהנה/ית"],
    "רואה": ["רואה", "רואה"], "מחכה": ["מחכה", "מחכה"], "היחיד": ["היחידה", "היחיד/ה"], "לבד": ["לבד", "לבד"], "מבואס": ["מבואסת", "מבואס/ת"],
    "עצוב": ["עצובה", "עצוב/ה"], "בודד": ["בודדה", "בודד/ה"], "מקנא": ["מקנאה", "מקנא/ה"], "אשם": ["אשמה", "אשם/ה"], "עייף": ["עייפה", "עייף/ה"],
    "מתבייש": ["מתביישת", "מתבייש/ת"], "מתוסכל": ["מתוסכלת", "מתוסכל/ת"], "מבולבל": ["מבולבלת", "מבולבל/ת"], "מוצף": ["מוצפת", "מוצף/ת"], "נעלב": ["נעלבת", "נעלב/ת"],
    "מתלבט": ["מתלבטת", "מתלבט/ת"], "ממש": ["ממש", "ממש"], "לא": ["לא", "לא"], "כבר": ["כבר", "כבר"], "עדיין": ["עדיין", "עדיין"], "גם": ["גם", "גם"], "באמת": ["באמת", "באמת"]
  };
  const NOFLIP = new Set(["ממש", "לא", "כבר", "עדיין", "גם", "באמת"]);
  const PRE = "(?:וכש|כש|ש|ו|ה|ל|ב|מ)?";
  const esc = s => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const B1 = "(^|[\\s\"'(“”״׳–\\-])", B2 = "(?=$|[\\s.,!?;:\"')“”״׳–\\-])";
  const PRE_P = "(?:וכש|כש|ש|ו)?"; // imperatives/pronoun: only conjunction prefixes (never ל/ב/מ – "לספר" is an infinitive)
  const PAIR_RX = PAIRS.map(([m, f, n]) => ({ rx: new RegExp(B1 + "(" + PRE_P + ")" + esc(m) + B2, "g"), f, n }));
  function normGender(g) { return g === "m" || g === "f" ? g : "n"; }
  // User words inside ״…״ / "…" are verbatim quotes and are never rewritten.
  function genderize(text, g) {
    const parts = String(text == null ? "" : text).split(/(״[^״]*״|"[^"]*"|“[^”]*”)/);
    return parts.map((p, i) => (i % 2 ? p : genderizePlain(p, g))).join("");
  }
  function genderizePlain(text, g) {
    g = normGender(g); let s = String(text == null ? "" : text);
    s = s.replace(/\[\[([^\]|]*)\|([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, m, f, n) => (g === "m" ? m : g === "f" ? f : (n != null ? n : m + "/" + f)));
    // content already written in the neutral slash form ("תבחר/י", "את/ה", "מרגיש/ה") -> resolve when gender is known
    if (g !== "n") {
      s = s.replace(/(^|[^\p{L}])(\p{L}+)\/(ה|י|ת|ית)(?![\p{L}\/])/gu, (all, b, w, suf) => {
        if (w === "את" && suf === "ה") return b + (g === "m" ? "אתה" : "את");
        const pair = PAIRS.find(x => x[2] === w + "/" + suf); if (pair) return b + (g === "m" ? pair[0] : pair[1]);
        const part = Object.keys(PART).find(k => PART[k][1] === w + "/" + suf); if (part) return b + (g === "m" ? part : PART[part][0]);
        return b + (g === "m" ? w : w + suf);
      });
    }
    if (g === "m") return s;
    // participles right after the pronoun (skip up to 2 adverbs: "אתה ממש לא מרגיש" -> "את ממש לא מרגישה")
    const toks = s.split(/(\s+)/);
    for (let i = 0; i < toks.length; i++) {
      const core = toks[i].replace(/^["'(“”״׳–\-]+/, "").replace(/[.,!?;:"'״׳“”)]+$/, "");
      if (!/^(?:וכש|כש|ש|ו)?אתה$/.test(core)) continue;
      for (let j = i + 2, seen = 0; j < toks.length && seen < 3; j += 2, seen++) {
        const w = toks[j], c = w.replace(/[.,!?;:"'״׳“”)]+$/, ""), rest = w.slice(c.length);
        if (NOFLIP.has(c)) continue;
        if (PART[c]) toks[j] = PART[c][g === "f" ? 0 : 1] + rest;
        break;
      }
    }
    s = toks.join("");
    for (const { rx, f, n } of PAIR_RX) s = s.replace(rx, (all, b, p) => b + p + (g === "f" ? f : n));
    return s;
  }
  function genderOf(onb) { // onboarding value -> m / f / n
    const v = String(onb || ""); if (v === "גבר" || v === "m" || v === "זכר" || v === "בלשון זכר") return "m"; if (v === "אישה" || v === "f" || v === "נקבה" || v === "בלשון נקבה") return "f"; return "n";
  }
  function styleOf(tone) { // onboarding "conversation style" -> direct / calm (old values mapped too)
    const v = String(tone || ""); if (/ישר ולעניין|ישיר|תכל/.test(v) || v === "direct") return "direct"; if (/רגוע|תומך/.test(v) || v === "calm") return "calm"; return null;
  }

  // ---------------- quoting / slots (session-only) ----------------
  const FILLERS = ["אחי", "אחותי", "וואלה", "בקיצור", "כאילו", "תשמע", "תשמעי", "יאללה", "אז", "נו", "טוב", "אוקיי", "אוקי", "היי", "יו", "הלו", "בעיקרון", "סתם", "תכלס", "האמת", "האמת ש", "גבר", "מאמי", "יעני", "שאלה", "רגע"];
  const PII = /(\d[\d\s\-]{4,}\d)|@|https?:|www\.|רחוב|רח'|רח׳|ת\.ז|תעודת זהות/;
  const EMO = [
    [["לחוץ", "לחוצה", "בלחץ", "סטרס", "מלחיץ"], ["לחוץ", "לחוצה", "לחוץ/ה"]], [["עצוב", "עצובה", "בדיכי", "מדוכא", "מדוכאת"], ["עצוב", "עצובה", "עצוב/ה"]],
    [["כועס", "כועסת", "עצבני", "עצבנית", "מעצבן", "רותח", "רותחת"], ["כועס", "כועסת", "כועס/ת"]], [["פגוע", "פגועה", "נעלב", "נעלבתי", "נפגעתי", "כואב לי"], ["פגוע", "פגועה", "פגוע/ה"]],
    [["מפחד", "מפחדת", "פוחד", "פוחדת", "חושש", "חוששת", "מפחיד"], ["מפחד", "מפחדת", "מפחד/ת"]], [["בודד", "בודדה", "לבד", "בדידות"], ["לבד", "לבד", "לבד"]],
    [["מבואס", "מבואסת", "מבאס", "באסה"], ["מבואס", "מבואסת", "מבואס/ת"]], [["מתוסכל", "מתוסכלת", "תסכול"], ["מתוסכל", "מתוסכלת", "מתוסכל/ת"]],
    [["מבולבל", "מבולבלת", "לא מבין", "לא מבינה"], ["מבולבל", "מבולבלת", "מבולבל/ת"]], [["גמור", "גמורה", "אין לי כוח", "עייף", "עייפה", "מותש", "מותשת"], ["גמור", "גמורה", "גמור/ה"]],
    [["מקנא", "מקנאה", "קנאה"], ["מקנא", "מקנאה", "מקנא/ה"]], [["אשם", "אשמה", "אשמתי"], ["אשם", "אשמה", "אשם/ה"]],
    [["פדיחה", "מתבייש", "מתביישת", "מביך"], ["נבוך", "נבוכה", "נבוך/ה"]], [["מוצף", "מוצפת", "בהלם", "המום", "המומה"], ["מוצף", "מוצפת", "מוצף/ת"]]
  ];
  function emotionOf(raw, g) {
    const t = " " + lower(raw) + " "; g = normGender(g);
    for (const [keys, forms] of EMO) if (keys.some(k => t.includes(k))) return forms[g === "m" ? 0 : g === "f" ? 1 : 2];
    return null;
  }
  function unsafeClause(c) {
    if (!c) return true; if (PII.test(c)) return true;
    if (has(" " + lower(c) + " ", PROFANE)) return true;
    try { if (BB && BB.detectCrisis(c).level > 0) return true; } catch (e) { return true; }
    return false;
  }
  function trimFillers(ws) { while (ws.length && FILLERS.includes(ws[0].replace(/[,.!?]/g, ""))) ws.shift(); return ws; }
  const clean = c => String(c).replace(/["“”״<>]/g, "").replace(/\s+/g, " ").trim();
  // Verbatim 2–7 word span of the user's own message (never rewritten). null when unsafe or unsure.
  function extractQuote(raw, opts) {
    opts = opts || {}; const s = String(raw || "");
    if (!s.trim() || /^(action|topic):/.test(s)) return null;
    try { if (BB && BB.detectCrisis(s).level > 0) return null; } catch (e) { return null; }
    const keys = (opts.keywords || []).map(lower).filter(Boolean);
    const clauses = s.split(/[.!?;\n,]+|\s[-–]\s|\sאבל\s/).map(clean).filter(Boolean);
    let best = null, bs = -1;
    for (const c of clauses) {
      let ws = trimFillers(wordsOf(c)); if (ws.length < 3) continue; // 1–2 words ("לא יודעת") are acknowledged, not quoted
      const lc = lower(ws.join(" ")); let sc = 0;
      if (keys.some(k => lc.includes(k))) sc += 2; if (emotionOf(lc, "m")) sc += 1.5; sc += Math.min(ws.length, 7) / 10;
      if (ws.length > 8) { // keep a 7-word window: from the clause start, unless the keyword/emotion word is further in
        let at = ws.findIndex(w => keys.some(k => lower(w).includes(k)) || emotionOf(w, "m")); if (at < 0) at = 0;
        const st = at < 7 ? 0 : Math.max(0, Math.min(at - 2, ws.length - 7)); ws = ws.slice(st, st + 7);
      }
      const q = ws.join(" ").replace(/[,.:;]+$/, "");
      if (q.length > 52 || unsafeClause(q)) continue;
      if (sc > bs) { bs = sc; best = q; }
    }
    return best;
  }
  const DIRECTION = ["מה לעשות", "מה אני עושה", "מה כדאי", "תגיד לי מה", "תגידי לי מה", "מה אתה ממליץ", "מה את ממליצה", "מה אתה חושב שאני צריך", "מה עושים", "איך מתקדמים", "מה הצעד"];
  const isDirection = raw => has(lower(raw), DIRECTION);
  function extractQuestion(raw) {
    const s = String(raw || ""); if (isDirection(s)) return null;
    for (const c of s.split(/(?<=\?)|[.!;\n]/).map(x => x.trim()).filter(Boolean)) {
      const ws = trimFillers(wordsOf(clean(c))), q = ws.join(" ").replace(/\?+$/, "");
      if (ws.length < 2 || ws.length > 9) continue;
      if (!/\?$/.test(c) && !/^(למה|איך|האם|מתי|כמה|מי|זה נורמלי|זה הגיוני)/.test(q)) continue;
      if (q.length > 60 || unsafeClause(q)) continue;
      return q;
    }
    return null;
  }
  const THANKS = ["תודה", "סבבה הבנתי", "עזרת לי", "אחלה", "מעולה", "הבנתי, תודה", "תותח"];

  // ---------------- stage tracking ----------------
  function StageTracker() { this.stage = "opening"; this.detail = 0; this.intent = null; this.n = 0; }
  StageTracker.prototype.update = function (ev) {
    // ev: {raw, intent, state, offered, chose}
    ev = ev || {}; const raw = String(ev.raw || "");
    if (ev.chose) { this.stage = "closing"; return this.stage; }
    if (/^(action|topic):/.test(raw)) return this.stage;
    this.n++;
    if (isDirection(raw)) { this.stage = "choosing"; return this.stage; }
    if (["choosing", "closing"].includes(this.stage) && has(lower(raw), THANKS)) { this.stage = "closing"; return this.stage; }
    if (ev.intent && ev.intent !== this.intent) { this.intent = ev.intent; this.detail = 0; this.stage = this.n <= 1 ? "opening" : "exploring"; return this.stage; }
    if (this.intent && wordsOf(raw).length >= 2) this.detail++;
    if (this.stage === "opening" && this.n > 1) this.stage = "exploring";
    const need = ev.state === "rushed" ? 1 : 2;
    if (this.stage === "exploring" && this.detail >= need && ev.state !== "shock") this.stage = "reframing";
    return this.stage;
  };

  // ---------------- composition ----------------
  const T = {
    reflect_full: ["״{quote}״ – [[אני שומע את זה|אני שומע את זה|אני שומע את זה]].", "אמרת ״{quote}״.", "״{quote}״. זה לא משפט קטן.", "אז ״{quote}״."],
    reflect_short: ["״{quote}״. תפסתי.", "״{quote}״ – הבנתי.", "״{quote}״. קיבלתי."],
    reflect_emo: ["נשמע ש[[אתה|את|את/ה]] {emotion} מזה.", "זה נשמע כמו משהו שמשאיר [[אותך|אותך|אותך]] {emotion}.", "מה שאני שומע: [[אתה|את|את/ה]] {emotion} עכשיו."],
    reflect_q: ["שאלת ״{question}״. שאלה הוגנת.", "״{question}״ – זאת שאלה שקשה לחיות איתה בלי תשובה."],
    shock_open: ["וואו, זה הרבה לקבל בבת אחת.", "אני איתך. זה נשמע כבד.", "רגע, נושמים. זה הרבה."],
    shock_hold: ["אין צורך לפתור הכול עכשיו.", "לא צריך להחליט כלום ברגע הזה.", "אפשר לקחת את זה צעד צעד."],
    shock_ground: "אם בא לך: נשימה איטית אחת, ולהרגיש את הרגליים על הרצפה. ואז נמשיך, בקצב שלך.",
    shock_q: ["רק דבר אחד: מה קרה הכי אחרון?", "מה הדבר הכי חזק שאני צריך לדעת כרגע?", "מה הכי יושב [[עליך|עלייך|עליך]] ברגע הזה?"],
    rushed_q: ["מה [[אתה רוצה|את רוצה|את/ה רוצה]] עכשיו – להבין למה זה קורה, או לדעת מה לעשות?", "יותר להבין, או יותר לפעול?"],
    permission: ["רוצה שאציע כמה כיוונים, או קודם שאגיד איך אני רואה את זה?", "[[אתה רוצה|את רוצה|את/ה רוצה]] שאציע כמה כיוונים, או שנמשיך לדבר על זה עוד קצת?"],
    perspective_q: ["מה מזה מרגיש לך נכון, ומה פחות?", "זה מתאים למה שקורה אצלך, או שאצלך זה אחרת?"],
    options_intro: ["יש כמה כיוונים אפשריים:", "הנה כמה כיוונים, בלי לחץ:", "כמה אפשרויות שאני רואה:"],
    options_ask: ["מה מהם מרגיש לך הכי קרוב? ההחלטה שלך.", "איזה מהם הכי מתאים לך? זה לגמרי שלך להחליט.", "מה מהם [[אתה|את|את/ה]] [[מרגיש|מרגישה|מרגיש/ה]] שהכי עובד לך? ההחלטה אצלך."],
    options_again: ["נראה שעוד אין כיוון שמרגיש נכון. מה הכי חסר לך כדי לבחור?", "אוקיי, אף אחד מהם לא תפס. מה כן היה מתאים לך?"],
    none_q: ["אוקיי, אף אחד מהם לא ממש מתאים. מה כן היה מרגיש לך נכון?", "סבבה, אז מה [[אתה|את|את/ה]] [[מרגיש|מרגישה|מרגיש/ה]] שכן יכול לעבוד?"],
    close_full: ["אז אם אני מסכם במילים שלך: ״{quote}״. ובחרת: {choice}.", "בוא נסכם: התחלנו ב״{quote}״, ובסוף בחרת כיוון: {choice}."],
    close_noquote: ["אז בוא נסכם: בחרת כיוון – {choice}."],
    close_short: ["סיכום: {choice}. זה שלך.", "אז: {choice}. סגור."],
    close_affirm: ["זה כיוון שבחרת בעצמך, ואפשר להתחיל בו בצעד קטן.", "זה לא פשוט לעצור ולחשוב ככה על מה שקורה. עשית את זה.", "לבחור כיוון אחד מתוך כל הבלגן – זה כבר צעד."],
    close_ask: ["מה פספסתי?", "יש משהו שהיית מוסיף לסיכום?"],
    close_door: "אפשר לחזור לכאן מתי שבא לך – גם רק כדי לספר איך הלך."
  };
  function fill(t, v) { return String(t).replace(/\{(\w+)\}/g, (_, k) => (v[k] != null ? v[k] : "")); }
  const firstSentence = s => { const m = String(s).match(/^.*?[.!?](?=\s|$)/); return m ? m[0] : String(s); };
  const WORDS_MAX = { rushed: 18, calm: 60, shock: 36 };
  // Split a long reply into short bubbles on sentence boundaries (display only).
  function splitBubbles(text, max) {
    max = max || 120; const s = String(text || ""); if (s.length <= max || /\n/.test(s)) return [s];
    const parts = s.match(/[^.!?]+[.!?]+["״”']?\s*|[^.!?]+$/g) || [s], out = []; let cur = "";
    for (const p of parts) { if ((cur + p).trim().length > max && cur.trim()) { out.push(cur.trim()); cur = p; } else cur += p; }
    if (cur.trim()) out.push(cur.trim()); return out.length ? out : [s];
  }
  // Post-check for any generated reply (AI or template): one question, length per state, no false reassurance, no crisis words.
  const FORBID = ["הכל יהיה בסדר", "הכול יהיה בסדר", "יהיה בסדר, אל תדאג", "תירגע", "תרגיע", "תירגעי"];
  function guardReply(text, state) {
    let s = String(text || "").replace(/\s+\n/g, "\n").trim(); if (!s) return null;
    try { if (BB && BB.detectCrisis(s).level > 0) return null; } catch (e) { return null; }
    if (has(s, FORBID)) return null;
    const qi = s.indexOf("?"); if (qi >= 0 && s.indexOf("?", qi + 1) > qi) s = s.slice(0, qi + 1);   // only one question
    const max = WORDS_MAX[state] || 60, ws = wordsOf(s);
    if (ws.length > max) { // cut at a sentence boundary under the limit, keep the question if there is one
      const sents = s.match(/[^.!?]+[.!?]+["״”']?|[^.!?]+$/g) || [s]; const q = sents.find(x => /\?/.test(x));
      let out = ""; for (const x of sents) { if (x === q) continue; if (wordsOf(out + x).length + (q ? wordsOf(q).length : 0) > max) break; out += x; }
      s = (out + (q || "")).trim(); if (!s || wordsOf(s).length > max + 4) s = wordsOf(q || sents[0]).slice(0, max).join(" ");
    }
    return s;
  }
  const api = { STATES, HSTAGES, features, scores, explicitRequest, prior, StateTracker, StageTracker, genderize, genderOf, styleOf, normGender,
    extractQuote, extractQuestion, emotionOf, isDirection, THANKS, T, fill, firstSentence, splitBubbles, guardReply, WORDS_MAX };
  if (isNode) module.exports = api; else root.BBHuman = api;
})(this);
