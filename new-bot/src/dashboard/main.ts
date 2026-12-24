import { openerOf } from "./database.js";
import { createDashboard } from "./server.js";

// Отдельная программа из того же образа. Настройки бота ей не нужны, и токенов у неё нет:
// только пароль на вход и адреса баз с правом чтения цифр.
const {
  DASHBOARD_PASSWORD = "",
  MONGODB_URI_PROD,
  MONGODB_URI_DEV,
  PORT = "3000",
} = process.env;

if (DASHBOARD_PASSWORD.length < 16) {
  console.error("DASHBOARD_PASSWORD must be at least 16 characters long");
  process.exit(1);
}

// База может быть недоступна при старте: страница откроется и скажет об этом
const databases = Object.entries({
  prod: MONGODB_URI_PROD,
  dev: MONGODB_URI_DEV,
}).flatMap(([name, uri]) => (uri ? [{ name, ...openerOf(uri) }] : []));
const bots = Object.fromEntries(
  databases.map(({ name, open }) => [name, open]),
);
if (Object.keys(bots).length === 0) {
  console.error("Set MONGODB_URI_PROD or MONGODB_URI_DEV");
  process.exit(1);
}

const server = await createDashboard(bots, DASHBOARD_PASSWORD);
await server.listen({ host: "0.0.0.0", port: Number(PORT) });
console.log("dashboard is ready");

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, async () => {
    await server.close();
    await Promise.all(databases.map(({ close }) => close()));
    process.exit(0);
  });
}
