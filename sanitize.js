// PII scrubber for opt-in KB-improvement samples. Pure. Used on the client BEFORE sending and again on the server.
// Removes: emails, URLs, @handles, phone numbers, Israeli ID / long numbers, street addresses, names after name cues,
// common first names, and any extra names passed in (e.g. the user's own nickname). Best-effort – not a guarantee.
(function (root) {
  const NAMES = ("נועה תמר מאיה יעל שירה אביגיל רוני ליאור עדי מיכל נועם אורי איתי דניאל יונתן עומר אריאל איתן יוסף דוד משה יעקב אברהם רפאל אליה אלון גיא עידו " +
    "רועי ניר טל שי שחר עמית אסף אופיר ליה הילה ענבל מור רותם עדן הדר דנה דנית לוטם אלמה מעיין ספיר יהלי אוריה אורין ליאל " +
    "מוחמד אחמד עלי חסן מחמוד יוסוף עומאר כרים סמיר נור לילא מרים פאטמה ריים איה חנין אמיר עמיר רמי סאמי ג'וני ג'ורג' סאלי רנא " +
    "דני יוסי אבי מוטי שרון רונן ערן אייל עופר ארז זיו שגיא אלעד גלעד בועז יואב נדב יובל עמרי אוהד ירדן נתנאל אליאור הראל שון ליאם " +
    "אנה מריה אולגה איגור דימה סשה מקסים ולדי קטיה ניקול דיאנה ויקה אלכס אנדריי ארטיום").split(/\s+/).filter(Boolean);
  const CUE = /(קוראים ל(?:ו|ה|י)|קוראים לה|שמו|שמה|השם של(?:ו|ה)|בשם|שקוראים ל(?:ו|ה))\s+(["'״]?)([^\s,.!?]+)/g;
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  function sanitize(text, opts) {
    opts = opts || {}; let s = String(text == null ? "" : text).replace(/[\u0000-\u001f]/g, " "); let n = 0;
    const sub = (rx, rep) => { s = s.replace(rx, () => { n++; return rep; }); };
    sub(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[מייל]");
    sub(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, "[קישור]");
    sub(/(^|\s)@[\w.]{2,}/g, " [משתמש]");
    sub(/(?:\+?972[-\s]?|0)(?:[23489]|5\d|7\d)[-\s]?\d{3}[-\s]?\d{4}\b/g, "[טלפון]");
    sub(/\d[\d\s-]{6,}\d/g, "[מספר]");
    sub(/\b\d{5,}\b/g, "[מספר]");
    sub(/(רחוב|רח['׳]|שדרות|שד['׳]|סמטת|כיכר)\s+[^\s,.!?]+(?:\s+[^\s,.!?\d]+){0,2}(?:\s+\d+)?/g, "[כתובת]");
    s = s.replace(CUE, (all, cue, q) => { n++; return cue + " " + q + "[שם]"; });
    const extra = (opts.names || []).map(x => String(x || "").trim()).filter(x => x.length >= 2);
    for (const nm of NAMES.concat(extra)) {
      const rx = new RegExp("(^|[\\s\"'(״׳])([ולבהמש]?)" + esc(nm) + "(?=$|[\\s.,!?;:\"')״׳])", "g");
      s = s.replace(rx, (all, b, p) => { n++; return b + p + "[שם]"; });
    }
    s = s.replace(/\s+/g, " ").trim().slice(0, opts.max || 600);
    return { text: s, removed: n };
  }
  const api = { sanitize, NAMES };
  if (typeof module !== "undefined") module.exports = api; else root.BBSanitize = api;
})(this);
