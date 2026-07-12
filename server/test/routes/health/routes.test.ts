import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { apiPrefix } from "../../../src/index";
import { healthRoutes } from "../../../src/routes/health/routes";

test("GET /api/v1/health returns ok", async () => {
  const app = Fastify({ logger: false });
  app.register(healthRoutes, { prefix: apiPrefix });

  const response = await app.inject({
    method: "GET",
    url: "/api/v1/health",
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: "ok" });

  await app.close();
});

