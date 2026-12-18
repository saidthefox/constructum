import { defineConfig } from "vitest/config"
import path from "node:path"

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  test: {
    // Portable tests use only files owned by this repository. Cross-repository and live-record
    // contracts are a separate, fail-closed suite in `vitest.stack.config.mts`.
    include: ["src/**/*.test.ts", "tools/__tests__/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/._*"],
    environment: "node",
  },
})
