// POST /api/sample  (user bearer token required)
// body: { topic, state, hstage, reason, text? }
//  - Always: increments an anonymous counter (no text, no user id stored in the counts table).
//  - text is stored ONLY if the user opted in (re-checked in the DB by kb_sample_add), after server-side PII sanitizing.
//  - Crisis text is never stored and not even counted: if the text trips the crisis detector the request is dropped.
const P = require('./_payments');
const { tokenOf } = require('./_access');
const S = require('./_sanitize');
const SAFE = require('./_safety');
const TOPICS = /^[a-z_]{0,20}$/, STATES = ['rushed', 'calm', 'shock'], HSTAGES = ['opening', 'exploring', 'reframing', 'choosing', 'closing'], REASONS = ['kb_miss', 'ai_free', 'options_none'];
const pick = (v, l, d) => (l.includes(v) ? v : d);
async function rpc(name, args) {
  const SR = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const r = await fetch(process.env.SUPABASE_URL + '/rest/v1/rpc/' + name, { method: 'POST', headers: { apikey: SR, Authorization: 'Bearer ' + SR, 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(name + '_' + r.status); return r.json();
}
module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).send('{"error":"method"}');
  try {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return res.status(503).send('{"error":"disabled"}');
    const user = await P.getUser(tokenOf(req)); if (!user) return res.status(401).send('{"error":"auth"}');
    let b; try { b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}); } catch (_) { return res.status(400).send('{"error":"json"}'); }
    const raw = typeof b.text === 'string' ? b.text.slice(0, 2000) : '';
    if (raw && SAFE.detectCrisis(raw).level > 0) return res.status(200).send('{"ok":true,"stored":false,"dropped":"crisis"}');
    const topic = TOPICS.test(String(b.topic || '')) ? String(b.topic || '') : '';
    const state = pick(b.state, STATES, 'calm'), hstage = pick(b.hstage, HSTAGES, null), reason = pick(b.reason, REASONS, 'kb_miss');
    const counted = await rpc('kb_count_hit', { p_user: user.id, p_topic: topic, p_state: state, p_reason: reason });
    let stored = false;
    if (raw) {
      const clean = S.sanitize(raw, { max: 600 }).text;
      if (clean.length >= 2 && !(SAFE.detectCrisis(clean).level > 0)) stored = !!(await rpc('kb_sample_add', { p_user: user.id, p_text: clean, p_topic: topic, p_state: state, p_hstage: hstage, p_reason: reason }));
    }
    res.status(200).send(JSON.stringify({ ok: true, counted: !!counted, stored }));
  } catch (e) { console.error('sample: failed', String(e && e.message || e).slice(0, 80)); res.status(502).send('{"error":"upstream"}'); }
};
