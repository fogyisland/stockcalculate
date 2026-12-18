import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

// Query-level Prisma logging is noisy (every auth check prints SQL), so make
// it opt-in via PRISMA_LOG_QUERY=1 instead of enabling it for all dev runs.
const shouldLogQueries = process.env.PRISMA_LOG_QUERY === "1";

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: shouldLogQueries ? ["query", "error", "warn"] : ["error"]
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
