# ביג ברדר – אפליקציית הדגמה (בלי AI)
https://sharonbeleli.github.io/big-brother-app/

## Humanity layer (2026-12-03)
- `human.js`: state detector (rushed / calm / shock, smoothed + hysteresis, explicit "בקיצור" / "לאט לאט" overrides), conversation stage tracker,
  gender templating (m / f / neutral slash forms; from onboarding "איך לפנות אליך?"), verbatim quoting (session only, never stored),
  reflect → validate → one question, permission before advice, 2–3 options on "מה לעשות", warm closing summary, reply guard, bubble splitting.
- Theme by state (`body[data-vibe]`): rushed = warm orange, calm = blue, shock / crisis = calm teal. Gradual, reduced-motion respected.
- Crisis layer (`safety.js`) still runs first and is unchanged; in crisis: no quotes, no templates, no AI before it, teal theme.
- AI turn gets `state`, `hstage`, `gender`, `style` (allowlisted server-side); turn output cap 450 tokens (reasoning shares the cap).
- KB-improvement data: anonymous counts always; sanitized text only with explicit opt-in (menu → "עזרה בשיפור התשובות"), via `/api/sample`
  (server re-sanitizes + re-checks crisis; DB re-checks consent). Requires migration `supabase/migrations/20261203000005_kb_improve.sql`.
