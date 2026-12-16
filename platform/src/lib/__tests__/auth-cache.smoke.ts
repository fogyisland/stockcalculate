import type { PrismaClient } from "@prisma/client";
import {
  getCachedUserBySessionId,
  invalidateAuthCache,
  invalidateAuthUser,
  SESSION_AUTH_TTL_MS,
} from "../auth-cache";

let failures = 0;
function check(label: string, condition: boolean): void {
  if (condition) console.log(`  PASS  ${label}`);
  else {
    failures += 1;
    console.log(`  FAIL  ${label}`);
  }
}

interface FakeCounters {
  sessionQueries: number;
  permissionQueries: number;
}

function createFakePrisma(counters: FakeCounters, expiresAt: Date): PrismaClient {
  const now = new Date();
  const user = {
    id: 7,
    username: "alice",
    displayName: "Alice",
    email: "alice@example.com",
    createdAt: now,
  };
  const fake = {
    session: {
      async findUnique(): Promise<unknown> {
        counters.sessionQueries += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return {
          id: 42,
          userId: user.id,
          expiresAt,
          user,
        };
      },
    },
    userRole: {
      async findMany(): Promise<unknown> {
        counters.permissionQueries += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return [
          {
            role: {
              code: "admin",
              permissions: [{ permission: { code: "job:run" } }, { permission: { code: "data:read" } }],
            },
          },
        ];
      },
    },
  };
  return fake as unknown as PrismaClient;
}

async function main(): Promise<void> {
  invalidateAuthCache();
  const counters: FakeCounters = { sessionQueries: 0, permissionQueries: 0 };
  const prisma = createFakePrisma(counters, new Date(Date.now() + 60_000));

  const [first, second] = await Promise.all([
    getCachedUserBySessionId(prisma, 42, 7),
    getCachedUserBySessionId(prisma, 42, 7),
  ]);
  check(
    "concurrent lookups are single-flighted",
    first?.id === 7 && second?.id === 7 && counters.sessionQueries === 1 && counters.permissionQueries === 1,
  );
  check(
    "permissions and roles populated",
    JSON.stringify(first?.permissions) === JSON.stringify(["job:run", "data:read"]) &&
      JSON.stringify(first?.roles) === JSON.stringify(["admin"]),
  );

  const third = await getCachedUserBySessionId(prisma, 42, 7);
  check(
    "cached lookup avoids database work",
    third?.id === 7 && counters.sessionQueries === 1 && counters.permissionQueries === 1,
  );

  if (first) first.permissions.push("injected");
  const fourth = await getCachedUserBySessionId(prisma, 42, 7);
  check("cached value is immutable across callers", fourth?.permissions.length === 2);

  const mismatch = await getCachedUserBySessionId(prisma, 42, 999);
  check("expected user id mismatch is rejected", mismatch === null);

  invalidateAuthUser(7);
  await getCachedUserBySessionId(prisma, 42, 7);
  check(
    "user invalidation forces a reload",
    counters.sessionQueries === 2 && counters.permissionQueries === 2,
  );

  invalidateAuthCache();
  const expiredPrisma = createFakePrisma(counters, new Date(Date.now() - 1_000));
  const beforeExpired = counters.sessionQueries;
  const expired = await getCachedUserBySessionId(expiredPrisma, 43, 7);
  check(
    "expired session is rejected without loading permissions",
    expired === null && counters.sessionQueries === beforeExpired + 1,
  );

  const ttlCheck = SESSION_AUTH_TTL_MS > 0 && SESSION_AUTH_TTL_MS <= 10_000;
  check("auth TTL is short", ttlCheck);

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nauth-cache smoke checks passed.");
}

main().catch((err: unknown) => {
  console.error("auth-cache smoke failed:", err);
  process.exit(1);
});
