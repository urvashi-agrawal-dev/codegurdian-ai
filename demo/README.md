# CodeGuardian demo workspace

Opened automatically by the "Run CodeGuardian Extension" launch configuration (F5).
Each file contains deliberate bugs for the presentation:

| File | What CodeGuardian should detect |
|---|---|
| `src/cart.js` | `'item' is not defined` (ESLint `no-undef`), loose equality, `var`, console |
| `src/checkout.js` | `eval` usage, `innerHTML` assignment (this file name used to be skipped) |
| `src/users.ts` | TypeScript type error (`TS2322`) and a missing property (`TS2741`) |
| `src/math.ts` | Clean code to try **Generate Tests** on (`divide`, `average`) |
