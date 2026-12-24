import { NextRequest, NextResponse } from "next/server";
import { prisma, ensureDatabaseSchema } from "@/lib/prisma";
import { createPresignedDownloadUrl } from "@/lib/r2";

export const dynamic = "force-dynamic";

/**
 * GET /api/bbb/[collegeSlug]/playback/[recordId]
 * Permanent playback endpoint for Moodle / LMS recordings stored in Cloudflare R2.
 * Redirects (302) to a fresh presigned inline R2 URL so links never expire.
 */
export async function GET(
  _req: NextRequest,
  context: { params: { collegeSlug: string; recordId: string } }
) {
  try {
    await ensureDatabaseSchema();
    const { collegeSlug, recordId } = context.params;

    const college = await prisma.college.findUnique({
      where: { slug: collegeSlug },
      select: { id: true },
    });
    if (!college) {
      return new NextResponse("College not found", { status: 404 });
    }

    const recording = await prisma.recording.findFirst({
      where: {
        collegeId: college.id,
        bbbRecordId: recordId,
      },
      select: { r2Key: true, playableUrl: true },
    });

    if (!recording) {
      return new NextResponse("Recording not found", { status: 404 });
    }

    if (recording.r2Key) {
      const { url } = await createPresignedDownloadUrl(recording.r2Key, 3600);
      return NextResponse.redirect(url, { status: 302 });
    }

    if (recording.playableUrl) {
      return NextResponse.redirect(recording.playableUrl, { status: 302 });
    }

    return new NextResponse("Playback URL unavailable", { status: 404 });
  } catch (err) {
    console.error("BBB playback redirect error:", err);
    return new NextResponse("Failed to load playback", { status: 500 });
  }
}
