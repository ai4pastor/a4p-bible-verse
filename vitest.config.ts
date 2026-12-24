import { fileURLToPath } from "node:url";

// 볼트를 만지는 모듈(bible-data · verse-index)도 가짜 볼트로 시험할 수 있게 obsidian을 작은 대역으로 바꾼다
export default {
  resolve: {
    alias: { obsidian: fileURLToPath(new URL("./tests/stubs/obsidian.ts", import.meta.url)) },
  },
  test: { include: ["tests/**/*.test.ts"] },
};
