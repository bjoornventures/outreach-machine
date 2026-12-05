// eslint-config-next 16 ships native flat configs, so they are imported directly.
//
// This file used to wrap them in FlatCompat, the bridge for eslintrc-style configs. Under
// eslint 9 that bridge threw before linting a single file:
//
//   TypeError: Converting circular structure to JSON
//     at ConfigValidator.formatErrors (@eslint/eslintrc/lib/shared/config-validator.js)
//
// The circular structure is the flat config itself — FlatCompat tried to validate an array of
// flat configs as if it were eslintrc, and JSON.stringify'd a plugin object that references
// itself. `npm run lint` had not run at all.
import cwv from "eslint-config-next/core-web-vitals";
import ts from "eslint-config-next/typescript";

export default [
  // Exactly the two configs this project has always extended — no extra rulesets bolted on
  // while fixing the loader, so the fix does not arrive disguised as 80 new errors.
  ...cwv,
  ...ts,
  {
    // Build output, dependencies and the throwaway working directory. scratchpad/ is tracked on
    // purpose (it holds one-off migration and probe scripts worth keeping) but it is not
    // application code and should never fail a lint run.
    ignores: [".next/**", "node_modules/**", "scratchpad/**", "next-env.d.ts", "tsconfig.tsbuildinfo"],
  },
];
