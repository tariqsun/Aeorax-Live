import { NextRequest, NextResponse } from "next/server";
import { prisma, ensureDatabaseSchema } from "@/lib/prisma";
import { startMigrationWorker } from "@/lib/bbb-migration";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await ensureDatabaseSchema();

    const [jobs, colleges, recordingStats] = await Promise.all([
      prisma.migrationJob.findMany({
        orderBy: { createdAt: "desc" },
        take: 25,
        include: {
          source: { select: { id: true, name: true, bbbUrl: true } },
          college: { select: { id: true, name: true, slug: true } },
          items: {
            orderBy: { updatedAt: "desc" },
            take: 15,
            select: {
              id: true,
              bbbRecordId: true,
              title: true,
              courseName: true,
              originServer: true,
              durationSeconds: true,
              sizeBytes: true,
              status: true,
              errorMessage: true,
            },
          },
        },
      }),
      prisma.college.findMany({
        select: {
          id: true,
          name: true,
          slug: true,
          recordingStorageLimitBytes: true,
          recordingRetentionDays: true,
        },
        orderBy: { name: "asc" },
      }),
      prisma.recording.groupBy({
        by: ["collegeId"],
        _sum: { sizeBytes: true },
        _count: { id: true },
      }),
    ]);

    const statMap = new Map(
      recordingStats.map((s) => [
        s.collegeId,
        {
          totalBytes: Number(s._sum.sizeBytes || BigInt(0)),
          recordingCount: s._count.id,
        },
      ])
    );

    let totalR2Bytes = 0;
    let totalR2Recordings = 0;
    const perCollegeStorage = colleges.map((c) => {
      const st = statMap.get(c.id) || { totalBytes: 0, recordingCount: 0 };
      totalR2Bytes += st.totalBytes;
      totalR2Recordings += st.recordingCount;
      return {
        collegeId: c.id,
        collegeName: c.name,
        collegeSlug: c.slug,
        recordingCount: st.recordingCount,
        totalBytes: st.totalBytes,
        limitBytes: Number(c.recordingStorageLimitBytes),
        recordingRetentionDays: c.recordingRetentionDays,
      };
    });

    const serializedJobs = jobs.map((j) => ({
      ...j,
      totalBytes: Number(j.totalBytes),
      transferredBytes: Number(j.transferredBytes),
      items: j.items.map((it) => ({
        ...it,
        sizeBytes: Number(it.sizeBytes),
      })),
    }));

    return NextResponse.json({
      success: true,
      jobs: serializedJobs,
      r2Analytics: {
        totalR2Bytes,
        totalR2Recordings,
        perCollegeStorage,
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to load migration jobs";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    await ensureDatabaseSchema();
    const body = await req.json();
    const sourceId = String(body.sourceId || "");
    const collegeId = String(body.collegeId || "");
    const originFilter = body.originFilter ? String(body.originFilter) : null;
    const recordings = Array.isArray(body.recordings) ? body.recordings : [];

    if (!sourceId || !collegeId || recordings.length === 0) {
      return NextResponse.json(
        { success: false, error: "sourceId, collegeId, and at least one recording are required" },
        { status: 400 }
      );
    }

    const college = await prisma.college.findUnique({ where: { id: collegeId } });
    if (!college) {
      return NextResponse.json({ success: false, error: "Target college not found" }, { status: 404 });
    }

    const job = await prisma.migrationJob.create({
      data: {
        sourceId,
        collegeId: college.id,
        collegeSlug: college.slug,
        originFilter,
        status: "PENDING",
        totalCount: recordings.length,
        items: {
          create: recordings.map((r: Record<string, unknown>) => ({
            bbbRecordId: String(r.recordId || ""),
            title: String(r.title || "Classroom Recording"),
            courseName: r.courseName ? String(r.courseName) : "General Classes",
            originServer: r.originServer ? String(r.originServer) : null,
            startTimeMs: BigInt(Number(r.startTimeMs || 0)),
            durationSeconds: Number(r.durationSeconds || 0),
            participants: Number(r.participants || 0),
            playbackUrl: String(r.playbackUrl || ""),
            metadataJson: r.metadataJson ? String(r.metadataJson) : null,
            status: "PENDING",
          })),
        },
      },
    });

    startMigrationWorker(job.id);

    return NextResponse.json({
      success: true,
      jobId: job.id,
      message: `Migration started for ${recordings.length} recordings -> ${college.name}`,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to start migration job";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    await ensureDatabaseSchema();
    const body = await req.json();
    const jobId = String(body.jobId || "");
    const action = String(body.action || "");

    if (!jobId || !["pause", "resume", "retry-failed"].includes(action)) {
      return NextResponse.json(
        { success: false, error: "Valid jobId and action (pause|resume|retry-failed) required" },
        { status: 400 }
      );
    }

    if (action === "pause") {
      await prisma.migrationJob.update({
        where: { id: jobId },
        data: { status: "PAUSED" },
      });
    } else if (action === "resume") {
      await prisma.migrationJob.update({
        where: { id: jobId },
        data: { status: "RUNNING" },
      });
      startMigrationWorker(jobId);
    } else if (action === "retry-failed") {
      await prisma.migrationItem.updateMany({
        where: { jobId, status: "FAILED" },
        data: { status: "PENDING", errorMessage: null },
      });
      await prisma.migrationJob.update({
        where: { id: jobId },
        data: { status: "RUNNING", failedCount: 0 },
      });
      startMigrationWorker(jobId);
    }

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to update migration job";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
