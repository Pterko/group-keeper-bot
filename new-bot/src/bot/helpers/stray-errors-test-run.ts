// Отдельный процесс для stray-errors.test.ts: роняет ли его ошибка, которую никто не поймал
import "@techstark/opencv-js";
import { surviveStrayErrors } from "#root/bot/helpers/stray-errors.js";

if (process.argv.includes("guarded")) {
  surviveStrayErrors();
}
Promise.reject(new Error("CHAT_WRITE_FORBIDDEN"));
setTimeout(() => {
  console.log("still alive");
  process.exit(0);
}, 3000);
