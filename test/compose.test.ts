import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("R8/R9 compose contract", () => {
  const compose = readFileSync(join(root, "docker-compose.yml"), "utf8");

  it("R8 sets Gatehouse env defaults on the app service", () => {
    assert.match(compose, /ORDER_HOLD_SECONDS: "\$\{ORDER_HOLD_SECONDS:-600\}"/);
    assert.match(
      compose,
      /WEBHOOK_RETRY_BASE_SECONDS: "\$\{WEBHOOK_RETRY_BASE_SECONDS:-2\}"/,
    );
    assert.match(compose, /WEBHOOK_ALLOWED_HOSTS: "\$\{WEBHOOK_ALLOWED_HOSTS:-\}"/);
    // App process always binds 8080; host map uses ${PORT:-8080}.
    assert.match(compose, /PORT: "8080"/);
    assert.doesNotMatch(compose, /env_file:/);
    assert.match(compose, /restart: unless-stopped/);
    assert.match(
      compose,
      /DATABASE_URL: "postgresql:\/\/\$\{POSTGRES_USER:-app\}:\$\{POSTGRES_PASSWORD:-change-me\}@db:5432\/\$\{POSTGRES_DB:-app\}"/,
    );
    assert.match(compose, /POSTGRES_PASSWORD: "\$\{POSTGRES_PASSWORD:-change-me\}"/);
  });

  it("R9 persists Postgres across restart via a named volume", () => {
    assert.match(compose, /pgdata:/);
    assert.match(compose, /pgdata:\/var\/lib\/postgresql\/data/);
  });

  it("R47 only defines app and db services", () => {
    assert.match(compose, /^  app:/m);
    assert.match(compose, /^  db:/m);
    assert.doesNotMatch(compose, /^  redis:/m);
    assert.doesNotMatch(compose, /^  worker:/m);
  });

  it("judges compose exposes only app 8080, not Postgres", () => {
    assert.match(compose, /"\$\{PORT:-8080\}:8080"/);
    assert.doesNotMatch(compose, /5432:5432/);
  });
});

describe("test compose override", () => {
  const testCompose = readFileSync(
    join(root, "docker-compose.test.yml"),
    "utf8",
  );

  it("publishes Postgres 5432 only via docker-compose.test.yml", () => {
    assert.match(testCompose, /5432:5432/);
  });
});

