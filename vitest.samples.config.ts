import { defineConfig } from "vitest/config";

// `npm run samples` only — runs real, billed API calls. Never part of `npm test`.
export default defineConfig({
  test: {
    include: ["scripts/samples/*.samples.ts"],
    environment: "node",
    testTimeout: 30 * 60 * 1000,
  },
});
