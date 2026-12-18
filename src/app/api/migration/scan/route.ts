import { NextRequest, NextResponse } from "next/server";
import { prisma, ensureDatabaseSchema } from "@/lib/prisma";
import { fetchExternalMeetings, fetchExternalRecordings } from "@/lib/bbb-migration";

export const dynamic = "force-dynamic";

/**
 * POST /api/migration/scan
 * Scans one or more linked BBB servers simultaneously and returns
 * origins, courses, recordings (marked if already imported), and live meetings.
 */
export async function POST(req: NextRequest) {
  try {
    await ensureDatabaseSchema();
    const body = await req.json();
    const sourceIds: string[] = Array.isArray(body.sourceIds)
      ? body.sourceIds
      : body.sourceId
        ? [String(body.sourceId)]
        : [];

    if (sourceIds.length === 0) {
      return NextResponse.json(
        { success: false, error: "Select at least one BBB source server" },
        { status: 400 }
      );
    }

    const sources = await prisma.migrationSource.findMany({
      where: { id: { in: sourceIds } },
    });

    const existingRows = await prisma.recording.findMany({
      select: { bbbRecordId: true, collegeId: true },
    });
    const importedMap = new Map(existingRows.map((r) => [r.bbbRecordId, r.collegeId]));

    const scanResults = await Promise.all(
      sources.map(async (src) => {
        const [recordings, liveMeetings] = await Promise.all([
          fetchExternalRecordings(src.bbbUrl, src.bbbSecret),
          fetchExternalMeetings(src.bbbUrl, src.bbbSecret),
        ]);

        await prisma.migrationSource.update({
          where: { id: src.id },
          data: {
            totalRecordings: recordings.length,
            lastCheckedAt: new Date(),
            status: "ACTIVE",
          },
        });

        const originCounts: Record<string, number> = {};
        const courseCounts: Record<string, number> = {};
        for (const rec of recordings) {
          originCounts[rec.originServer] = (originCounts[rec.originServer] || 0) + 1;
          courseCounts[rec.courseName] = (courseCounts[rec.courseName] || 0) + 1;
        }

        return {
          sourceId: src.id,
          sourceName: src.name,
          originCounts,
          courseCounts,
          liveMeetings,
          recordings: recordings.map((r) => ({
            ...r,
            sourceId: src.id,
            sourceName: src.name,
            alreadyImported: importedMap.has(r.recordId),
          })),
        };
      })
    );

    return NextResponse.json({ success: true, servers: scanResults });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to scan BBB servers";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
