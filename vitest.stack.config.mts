import { defineConfig } from "vitest/config"
import path from "node:path"

/**
 * Cross-repository release contracts. Tests in this suite require explicit absolute roots and
 * fail when an artifact is absent; no operator-specific path defaults and no conditional skips.
 */
export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  test: {
    include: ["tools/stack-tests/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/._*"],
    environment: "node",
  },
})
