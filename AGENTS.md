# AGENTS.md — working on B_Be_Bee-lrclib

A distilled guide for AI programming assistants and contributors working on `B_Be_Bee-lrclib`.

---

## 1. What this repository is

`B_Be_Bee-lrclib` is the official default lyric source for BBeBee, fetching synced and plain lyrics from [lrclib.net](https://lrclib.net).
It is an independent lyric source repository following the BBeBee v3 source artifact contract:
- `src/source.json`: Metadata definition. The document `id` MUST be `"builtin-lrclib"` so that in-app built-in source upgrade mechanisms work seamlessly.
- `src/source.js`: Sandboxed JavaScript executing in QuickJS realm, exporting `searchLyrics({ title, artist, duration, httpFetch })`.
- `index.json`: Compiled single-file distribution artifact in the repository root with inlined `script`.

---

## 2. Invariants

- Document `id` MUST remain `"builtin-lrclib"`.
- `allowedHosts` MUST contain `lrclib.net`.
- Script code in `src/source.js` must be readable, well-commented, and unminified. Obfuscation is strictly rejected by the validator.

---

## 3. Commands

```bash
# Compile src/source.json + src/source.js into root index.json
node scripts/compile.mjs

# Validate readability, byte-for-byte reproducibility, and schema
node scripts/validate.mjs

# Run negative test suite
node scripts/validate.mjs --test
```

---

## 4. Acceptance Gate

Before finishing any change:
- `node scripts/validate.mjs` must output **0 errors**.
- Recompiling must be byte-for-byte identical to committed `index.json`.
- `node scripts/validate.mjs --test` must pass.
