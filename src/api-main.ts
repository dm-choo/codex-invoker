import { buildApi } from "./api/server.js";
import { bootstrap } from "./bootstrap.js";

const resources = await bootstrap();
const app = buildApi(resources);

const shutdown = async () => {
  await app.close();
  resources.database.close();
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

await app.listen({ host: resources.runtime.host, port: resources.runtime.port });
