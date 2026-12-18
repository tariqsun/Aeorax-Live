import { NextRequest, NextResponse } from "next/server";
import { prisma, ensureDatabaseSchema } from "@/lib/prisma";
import { fetchExternalRecordings } from "@/lib/bbb-migration";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await ensureDatabaseSchema();
    const sources = await prisma.migrationSource.findMany({
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        bbbUrl: true,
        status: true,
        totalRecordings: true,
        lastCheckedAt: true,
        createdAt: true,
      },
    });
    return NextResponse.json({ success: true, sources });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to load migration sources";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    await ensureDatabaseSchema();
    const body = await req.json();
    const name = String(body.name || "").trim();
    const bbbUrl = String(body.bbbUrl || "").trim();
    const bbbSecret = String(body.bbbSecret || "").trim();

    if (!name || !bbbUrl || !bbbSecret) {
      return NextResponse.json(
        { success: false, error: "Server name, BBB API URL, and Shared Secret are required" },
        { status: 400 }
      );
    }

    const recordings = await fetchExternalRecordings(bbbUrl, bbbSecret);

    const source = await prisma.migrationSource.create({
      data: {
        name,
        bbbUrl: bbbUrl.replace(/\/+$/, "") + "/",
        bbbSecret,
        status: "ACTIVE",
        totalRecordings: recordings.length,
        lastCheckedAt: new Date(),
      },
      select: {
        id: true,
        name: true,
        bbbUrl: true,
        status: true,
        totalRecordings: true,
        lastCheckedAt: true,
        createdAt: true,
      },
    });

    return NextResponse.json({ success: true, source });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to connect BBB server";
    return NextResponse.json({ success: false, error: message }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    await ensureDatabaseSchema();
    const id = new URL(req.url).searchParams.get("id");
    if (!id) {
      return NextResponse.json({ success: false, error: "id is required" }, { status: 400 });
    }
    await prisma.migrationSource.delete({ where: { id } });
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to delete source";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
