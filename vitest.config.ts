import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/errors.ts", "src/settings.ts", "src/runner.ts", "src/query.ts", "src/normalize.ts", "src/scribe-client.ts", "src/factory.ts"],
      thresholds: { lines: 90, functions: 90, branches: 85, statements: 90 },
    },
  },
});
