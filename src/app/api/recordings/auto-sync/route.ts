import { NextRequest, NextResponse } from "next/server";
import { prisma, ensureDatabaseSchema } from "@/lib/prisma";
import { fetchExternalRecordings, startMigrationWorker } from "@/lib/bbb-migration";

export const dynamic = "force-dynamic";

function resolveNodeUrlAndSecret(): { bbbUrl: string; secret: string; name: string } {
  const rawUrl = (
    process.env.SCALELITE_API_URL || "https://node1.nesthost.net/bigbluebutton/api"
  ).replace(/\/+$/, "");
  const bbbUrl = `${rawUrl}/`;

  let secret = process.env.SCALELITE_SHARED_SECRET || "aeorax_scalelite_master_secret_2026";
  let name = "Aeorax Primary BBB Node";

  if (bbbUrl.includes("node1.nesthost.net")) {
    secret = process.env.NODE1_SHARED_SECRET || "JrenQwLngjSY7ApXWzpQvyFz36Z4oaSO7G4eJcKY";
    name = "Aeorax Node 1 (Auto-Sync)";
  } else if (bbbUrl.includes("node2.nesthost.net")) {
    secret = process.env.NODE2_SHARED_SECRET || "rxHrPQPEvbFtovVJqnQaCyGsLcyzAtMku9XBqmtIY";
    name = "Aeorax Node 2 (Auto-Sync)";
  }

  return { bbbUrl, secret, name };
}

/**
 * Matches a recording's origin/metadata to the right College in PostgreSQL.
 */
function matchCollege(
  rec: { originServer: string; metadataJson: string },
  colleges: Array<{ id: string; slug: string; name: string }>
): { id: string; slug: string; name: string } | null {
  const origin = (rec.originServer || "").toLowerCase();
  let slugMeta = "";
  try {
    const parsed = JSON.parse(rec.metadataJson || "{}");
    slugMeta = String(parsed.collegeslug || "").toLowerCase();
  } catch {
    slugMeta = "";
  }

  for (const c of colleges) {
    const slug = c.slug.toLowerCase();
    if (slugMeta && slugMeta === slug) return c;
    if (origin && origin.includes(slug)) return c;
  }

  // Fallback for known central-college domain
  if (origin.includes("central-college")) {
    return colleges.find((c) => c.slug === "central-college") || null;
  }

  return null;
}

/**
 * GET or POST /api/recordings/auto-sync
 * Scans the active BBB node for newly finished class recordings that are not yet in Cloudflare R2
 * and queues a 4x parallel migration job per college automatically.
 */
async function runAutoSync(req: NextRequest) {
  try {
    await ensureDatabaseSchema();

    // Optional token guard when AUTO_SYNC_TOKEN is configured in production env
    const requiredToken = process.env.AUTO_SYNC_TOKEN;
    if (requiredToken) {
      const provided =
        req.headers.get("x-auto-sync-token") || req.nextUrl.searchParams.get("token") || "";
      if (provided !== requiredToken) {
        return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
      }
    }

    const { bbbUrl, secret, name } = resolveNodeUrlAndSecret();
    const externalRecordings = await fetchExternalRecordings(bbbUrl, secret);

    if (externalRecordings.length === 0) {
      return NextResponse.json({
        success: true,
        source: bbbUrl,
        checked: 0,
        alreadyInR2: 0,
        queuedCount: 0,
        jobs: [],
      });
    }

    const [existing, colleges] = await Promise.all([
      prisma.recording.findMany({
        where: {
          bbbRecordId: { in: externalRecordings.map((r) => r.recordId) },
        },
        select: { bbbRecordId: true },
      }),
      prisma.college.findMany({
        select: { id: true, slug: true, name: true },
      }),
    ]);

    const existingSet = new Set(existing.map((e) => e.bbbRecordId));
    const byCollege = new Map<
      string,
      { college: { id: string; slug: string; name: string }; items: typeof externalRecordings }
    >();

    let alreadyInR2 = 0;
    let unmatched = 0;

    for (const rec of externalRecordings) {
      if (existingSet.has(rec.recordId)) {
        alreadyInR2 += 1;
        continue;
      }
      const college = matchCollege(rec, colleges);
      if (!college) {
        unmatched += 1;
        continue;
      }
      const bucket = byCollege.get(college.id) || { college, items: [] };
      bucket.items.push(rec);
      byCollege.set(college.id, bucket);
    }

    if (byCollege.size === 0) {
      return NextResponse.json({
        success: true,
        source: bbbUrl,
        checked: externalRecordings.length,
        alreadyInR2,
        unmatched,
        queuedCount: 0,
        jobs: [],
      });
    }

    // Ensure a MigrationSource record exists for this node
    let source = await prisma.migrationSource.findFirst({
      where: { bbbUrl },
    });
    if (!source) {
      source = await prisma.migrationSource.create({
        data: {
          name,
          bbbUrl,
          bbbSecret: secret,
          status: "ACTIVE",
          totalRecordings: externalRecordings.length,
          lastCheckedAt: new Date(),
        },
      });
    } else {
      await prisma.migrationSource.update({
        where: { id: source.id },
        data: { totalRecordings: externalRecordings.length, lastCheckedAt: new Date() },
      });
    }

    const jobs: Array<{ jobId: string; collegeSlug: string; count: number }> = [];
    let queuedCount = 0;

    for (const { college, items } of Array.from(byCollege.values())) {
      const job = await prisma.migrationJob.create({
        data: {
          sourceId: source.id,
          collegeId: college.id,
          collegeSlug: college.slug,
          originFilter: "auto-sync",
          status: "PENDING",
          totalCount: items.length,
          items: {
            create: items.map((r) => ({
              bbbRecordId: r.recordId,
              title: r.title,
              courseName: r.courseName,
              originServer: r.originServer,
              startTimeMs: BigInt(r.startTimeMs || 0),
              durationSeconds: r.durationSeconds,
              participants: r.participants,
              playbackUrl: r.playbackUrl,
              metadataJson: r.metadataJson,
              status: "PENDING",
            })),
          },
        },
      });

      startMigrationWorker(job.id);
      jobs.push({ jobId: job.id, collegeSlug: college.slug, count: items.length });
      queuedCount += items.length;
    }

    return NextResponse.json({
      success: true,
      source: bbbUrl,
      checked: externalRecordings.length,
      alreadyInR2,
      unmatched,
      queuedCount,
      jobs,
    });
  } catch (error) {
    console.error("Auto-sync error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Auto-sync failed",
      },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return runAutoSync(req);
}

export async function POST(req: NextRequest) {
  return runAutoSync(req);
}
