import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "profiles/**",
    // Content-addressed historical source is verified byte-for-byte and must not acquire current
    // style fixes. Only the active source tree participates in today's lint contract.
    "rulesets/**",
    "**/._*",
  ]),
  // Test doubles intentionally model partial Prisma clients and event fixtures. Keep production
  // strict without making every isolated double reproduce the generated client type universe.
  {
    files: ["src/**/*.test.ts", "tools/**/*.test.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  // testdata/ holds scripts run by hand, kept as written: the Amendment 17 canon's generator and its probe of a record
  // copy (testdata/a17-canon). A CommonJS script loads with require(), and the probe reads the record's untyped JSON.
  // Nothing pins their bytes, but they are the record of how the canon was made, so they are not restyled to pass.
  {
    files: ["testdata/**"],
    rules: { "@typescript-eslint/no-require-imports": "off", "@typescript-eslint/no-explicit-any": "off" },
  },
]);

export default eslintConfig;
