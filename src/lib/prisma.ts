import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

let _schemaEnsured = false;

/**
 * Self-healing production schema synchronizer.
 * Ensures newly added columns exist in PostgreSQL without downtime.
 */
export async function ensureDatabaseSchema() {
  if (_schemaEnsured) return;
  try {
    await prisma.$executeRawUnsafe('ALTER TABLE "Node" ADD COLUMN IF NOT EXISTS "ramUsedGb" DOUBLE PRECISION DEFAULT 0');
    await prisma.$executeRawUnsafe('ALTER TABLE "Node" ADD COLUMN IF NOT EXISTS "diskUsedGb" DOUBLE PRECISION DEFAULT 0');
    await prisma.$executeRawUnsafe('ALTER TABLE "Node" ADD COLUMN IF NOT EXISTS "ramUsagePercent" DOUBLE PRECISION DEFAULT 0');
    await prisma.$executeRawUnsafe('ALTER TABLE "Node" ADD COLUMN IF NOT EXISTS "diskUsagePercent" DOUBLE PRECISION DEFAULT 0');
    await prisma.$executeRawUnsafe('ALTER TABLE "College" ADD COLUMN IF NOT EXISTS "plan" TEXT DEFAULT \'Standard College (8 Rooms)\'');
    await prisma.$executeRawUnsafe('ALTER TABLE "Node" ADD COLUMN IF NOT EXISTS "sharedSecret" TEXT');
    await prisma.$executeRawUnsafe('ALTER TABLE "Node" ADD COLUMN IF NOT EXISTS "sshPassword" TEXT');
    await prisma.$executeRawUnsafe('ALTER TABLE "Recording" ADD COLUMN IF NOT EXISTS "courseName" TEXT');
    await prisma.$executeRawUnsafe('ALTER TABLE "Recording" ADD COLUMN IF NOT EXISTS "originServer" TEXT');
    await prisma.$executeRawUnsafe('ALTER TABLE "Recording" ADD COLUMN IF NOT EXISTS "participants" INTEGER DEFAULT 0');
    await prisma.$executeRawUnsafe('ALTER TABLE "Recording" ADD COLUMN IF NOT EXISTS "sourceServerId" TEXT');
    await prisma.$executeRawUnsafe('ALTER TABLE "Recording" ADD COLUMN IF NOT EXISTS "metadataJson" TEXT');
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "MigrationSource" (
        "id" TEXT PRIMARY KEY,
        "name" TEXT NOT NULL,
        "bbbUrl" TEXT NOT NULL,
        "bbbSecret" TEXT NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'ACTIVE',
        "totalRecordings" INTEGER NOT NULL DEFAULT 0,
        "lastCheckedAt" TIMESTAMP(3),
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "MigrationJob" (
        "id" TEXT PRIMARY KEY,
        "sourceId" TEXT NOT NULL REFERENCES "MigrationSource"("id") ON DELETE CASCADE,
        "collegeId" TEXT NOT NULL REFERENCES "College"("id") ON DELETE CASCADE,
        "collegeSlug" TEXT NOT NULL,
        "originFilter" TEXT,
        "status" TEXT NOT NULL DEFAULT 'PENDING',
        "totalCount" INTEGER NOT NULL DEFAULT 0,
        "completedCount" INTEGER NOT NULL DEFAULT 0,
        "failedCount" INTEGER NOT NULL DEFAULT 0,
        "totalBytes" BIGINT NOT NULL DEFAULT 0,
        "transferredBytes" BIGINT NOT NULL DEFAULT 0,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "MigrationItem" (
        "id" TEXT PRIMARY KEY,
        "jobId" TEXT NOT NULL REFERENCES "MigrationJob"("id") ON DELETE CASCADE,
        "bbbRecordId" TEXT NOT NULL,
        "title" TEXT NOT NULL,
        "courseName" TEXT,
        "originServer" TEXT,
        "startTimeMs" BIGINT NOT NULL DEFAULT 0,
        "durationSeconds" INTEGER NOT NULL DEFAULT 0,
        "participants" INTEGER NOT NULL DEFAULT 0,
        "playbackUrl" TEXT NOT NULL,
        "r2Key" TEXT,
        "sizeBytes" BIGINT NOT NULL DEFAULT 0,
        "status" TEXT NOT NULL DEFAULT 'PENDING',
        "errorMessage" TEXT,
        "metadataJson" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE("jobId", "bbbRecordId")
      )
    `);
    _schemaEnsured = true;
  } catch (err) {
    console.warn("Schema auto-heal warning:", err);
  }
}

