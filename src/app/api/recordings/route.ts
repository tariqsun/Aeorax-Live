import { NextRequest, NextResponse } from "next/server";
import { prisma, ensureDatabaseSchema } from "@/lib/prisma";
import { createPresignedDownloadUrl, deleteObjectFromR2 } from "@/lib/r2";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    await ensureDatabaseSchema();
    const { searchParams } = new URL(req.url);
    const collegeId = searchParams.get("collegeId") || "";
    const collegeSlug = searchParams.get("collegeSlug") || "";
    const search = (searchParams.get("search") || "").trim();
    const dateFrom = searchParams.get("dateFrom") || "";
    const dateTo = searchParams.get("dateTo") || "";
    const sizeFilter = searchParams.get("sizeFilter") || "ALL";
    const sort = searchParams.get("sort") || "newest";
    const page = Math.max(1, Number(searchParams.get("page") || 1));
    const limit = Math.min(100, Math.max(1, Number(searchParams.get("limit") || 12)));

    const where: Record<string, unknown> = {};
    if (collegeId && collegeId !== "ALL") {
      where.collegeId = collegeId;
    } else if (collegeSlug && collegeSlug !== "ALL") {
      where.college = { slug: collegeSlug };
    }
    if (search) {
      where.OR = [
        { title: { contains: search, mode: "insensitive" } },
        { courseName: { contains: search, mode: "insensitive" } },
      ];
    }
    if (dateFrom || dateTo) {
      const dateCond: Record<string, Date> = {};
      if (dateFrom) dateCond.gte = new Date(`${dateFrom}T00:00:00.000Z`);
      if (dateTo) dateCond.lte = new Date(`${dateTo}T23:59:59.999Z`);
      where.publishedAt = dateCond;
    }
    if (sizeFilter === "UNDER_50") {
      where.sizeBytes = { lt: BigInt(50 * 1024 * 1024) };
    } else if (sizeFilter === "OVER_50") {
      where.sizeBytes = { gte: BigInt(50 * 1024 * 1024) };
    } else if (sizeFilter === "OVER_150") {
      where.sizeBytes = { gte: BigInt(150 * 1024 * 1024) };
    }

    const orderBy =
      sort === "oldest"
        ? [{ publishedAt: "asc" as const }, { createdAt: "asc" as const }]
        : sort === "largest"
          ? [{ sizeBytes: "desc" as const }]
          : sort === "smallest"
            ? [{ sizeBytes: "asc" as const }]
            : sort === "longest"
              ? [{ durationSeconds: "desc" as const }]
              : [{ publishedAt: "desc" as const }, { createdAt: "desc" as const }];

    const [totalCount, rows] = await Promise.all([
      prisma.recording.count({ where }),
      prisma.recording.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
        include: {
          college: { select: { id: true, name: true, slug: true, recordingRetentionDays: true } },
          room: { select: { id: true, name: true } },
        },
      }),
    ]);

    const recordings = await Promise.all(
      rows.map(async (r) => {
        let streamUrl: string | null = null;
        let downloadUrl: string | null = null;
        if (r.r2Key) {
          try {
            const safeName = `${(r.title || r.bbbRecordId).slice(0, 60)}.mp4`;
            const [streamRes, downloadRes] = await Promise.all([
              createPresignedDownloadUrl(r.r2Key, 3600),
              createPresignedDownloadUrl(r.r2Key, 3600, safeName),
            ]);
            streamUrl = streamRes.url;
            downloadUrl = downloadRes.url;
          } catch {
            streamUrl = null;
            downloadUrl = null;
          }
        }
        return {
          id: r.id,
          bbbRecordId: r.bbbRecordId,
          title: r.title,
          courseName: r.courseName || r.room?.name || "General Classes",
          originServer: r.originServer,
          durationSeconds: r.durationSeconds,
          sizeBytes: Number(r.sizeBytes),
          r2Key: r.r2Key,
          status: r.status,
          publishedAt: r.publishedAt,
          expiresAt: r.expiresAt,
          college: r.college,
          streamUrl,
          downloadUrl,
        };
      })
    );

    return NextResponse.json({
      success: true,
      recordings,
      totalCount,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(totalCount / limit)),
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to load recordings";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

async function deleteRecordingRecords(ids: string[]) {
  const targets = await prisma.recording.findMany({
    where: { id: { in: ids } },
    select: { id: true, collegeId: true, r2Key: true, sizeBytes: true },
  });

  let deletedCount = 0;
  let freedBytes = 0;

  for (const rec of targets) {
    if (rec.r2Key) {
      try {
        await deleteObjectFromR2(rec.r2Key);
      } catch (err) {
        console.warn(`R2 delete warning for ${rec.r2Key}:`, err);
      }
    }
    await prisma.recording.delete({ where: { id: rec.id } });
    await prisma.quotaLedger.create({
      data: {
        collegeId: rec.collegeId,
        eventType: "RECORDING_DELETED_FROM_R2",
        storageDeltaBytes: -rec.sizeBytes,
        activeRoomsSnapshot: 0,
        activeParticipantsSnapshot: 0,
      },
    });
    deletedCount++;
    freedBytes += Number(rec.sizeBytes);
  }

  return { deletedCount, freedBytes };
}

export async function DELETE(req: NextRequest) {
  try {
    await ensureDatabaseSchema();
    const singleId = new URL(req.url).searchParams.get("id");
    let ids: string[] = singleId ? [singleId] : [];

    if (ids.length === 0) {
      const body = await req.json().catch(() => ({}));
      if (Array.isArray(body.ids)) {
        ids = body.ids.map(String).filter(Boolean);
      }
    }

    if (ids.length === 0) {
      return NextResponse.json(
        { success: false, error: "Provide recording id or ids[]" },
        { status: 400 }
      );
    }

    const result = await deleteRecordingRecords(ids);
    return NextResponse.json({ success: true, ...result });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to delete recordings";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    await ensureDatabaseSchema();
    const body = await req.json();
    if (body.action !== "prune-expired") {
      return NextResponse.json({ success: false, error: "Unsupported action" }, { status: 400 });
    }

    const where: Record<string, unknown> = {
      expiresAt: { lte: new Date() },
    };
    if (body.collegeId) {
      where.collegeId = String(body.collegeId);
    }

    const expired = await prisma.recording.findMany({
      where,
      select: { id: true },
    });

    const result = await deleteRecordingRecords(expired.map((e) => e.id));
    return NextResponse.json({ success: true, ...result });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to prune expired recordings";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
