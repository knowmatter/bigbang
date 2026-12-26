import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Some tests run real git, which is slow on a busy machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
