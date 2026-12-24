import crypto from "crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { prisma } from "@/lib/prisma";
import { getR2Client, getR2Config } from "@/lib/r2";

export interface ExternalRecording {
  recordId: string;
  meetingId: string;
  title: string;
  courseName: string;
  originServer: string;
  startTimeMs: number;
  endTimeMs: number;
  durationSeconds: number;
  participants: number;
  playbackUrl: string;
  metadataJson: string;
}

export interface ExternalMeeting {
  meetingId: string;
  meetingName: string;
  courseName: string;
  originServer: string;
  participantCount: number;
  maxUsers: number;
  createDate: string;
  running: boolean;
}

/**
 * Build a SHA-1 signed BigBlueButton API URL.
 */
export function buildBbbApiUrl(
  bbbUrl: string,
  call: string,
  query: string,
  secret: string
): string {
  const base = bbbUrl.replace(/\/+$/, "") + "/";
  const checksum = crypto
    .createHash("sha1")
    .update(call + query + secret)
    .digest("hex");
  const sep = query ? "&" : "";
  return `${base}${call}?${query}${sep}checksum=${checksum}`;
}

function extractTag(xml: string, tag: string): string {
  const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, "i"));
  if (!match) return "";
  return match[1]
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .trim();
}

/**
 * Fetch and parse all published recordings from an external BBB server.
 */
export async function fetchExternalRecordings(
  bbbUrl: string,
  secret: string
): Promise<ExternalRecording[]> {
  const url = buildBbbApiUrl(bbbUrl, "getRecordings", "", secret);
  const res = await fetch(url, {
    headers: { "User-Agent": "Aeorax-Migration/1.0" },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`BBB API HTTP ${res.status}`);
  }
  const xml = await res.text();
  if (extractTag(xml, "returncode") !== "SUCCESS") {
    throw new Error(extractTag(xml, "message") || "BBB getRecordings failed");
  }

  const blocks = xml.match(/<recording>[\s\S]*?<\/recording>/g) || [];
  const results: ExternalRecording[] = [];

  for (const block of blocks) {
    const recordId = extractTag(block, "recordID");
    if (!recordId) continue;

    const startTimeMs = Number(extractTag(block, "startTime") || 0);
    const endTimeMs = Number(extractTag(block, "endTime") || 0);
    const lengthMin = Number(extractTag(block, "length") || 0);
    const durationSeconds =
      endTimeMs > startTimeMs
        ? Math.floor((endTimeMs - startTimeMs) / 1000)
        : lengthMin * 60;

    const metadataBlock = extractTag(block, "metadata");
    const courseName =
      extractTag(metadataBlock, "bbb-context") ||
      extractTag(metadataBlock, "bbb-context-name") ||
      "General Classes";
    const originServer =
      extractTag(metadataBlock, "bbb-origin-server-name") || "direct";
    const contextLabel = extractTag(metadataBlock, "bbb-context-label");
    const title =
      extractTag(block, "name") ||
      extractTag(metadataBlock, "bbb-recording-name") ||
      "Classroom Recording";

    const playbackUrl = extractTag(block, "url");
    if (!playbackUrl) continue;

    results.push({
      recordId,
      meetingId: extractTag(block, "meetingID"),
      title,
      courseName,
      originServer,
      startTimeMs,
      endTimeMs,
      durationSeconds,
      participants: Number(extractTag(block, "participants") || 0),
      playbackUrl,
      metadataJson: JSON.stringify({
        courseName,
        contextLabel,
        originServer,
        collegeslug: extractTag(metadataBlock, "collegeslug"),
        meetingId: extractTag(block, "meetingID"),
        startTimeMs,
        endTimeMs,
      }),
    });
  }

  return results;
}

/**
 * Fetch active/scheduled meetings from an external BBB server.
 */
export async function fetchExternalMeetings(
  bbbUrl: string,
  secret: string
): Promise<ExternalMeeting[]> {
  const url = buildBbbApiUrl(bbbUrl, "getMeetings", "", secret);
  const res = await fetch(url, {
    headers: { "User-Agent": "Aeorax-Migration/1.0" },
    cache: "no-store",
  });
  if (!res.ok) return [];
  const xml = await res.text();
  if (extractTag(xml, "returncode") !== "SUCCESS") return [];

  const blocks = xml.match(/<meeting>[\s\S]*?<\/meeting>/g) || [];
  return blocks.map((block) => {
    const metadataBlock = extractTag(block, "metadata");
    return {
      meetingId: extractTag(block, "meetingID"),
      meetingName: extractTag(block, "meetingName"),
      courseName:
        extractTag(metadataBlock, "bbb-context") || "Live Classroom",
      originServer:
        extractTag(metadataBlock, "bbb-origin-server-name") || "direct",
      participantCount: Number(extractTag(block, "participantCount") || 0),
      maxUsers: Number(extractTag(block, "maxUsers") || 0),
      createDate: extractTag(block, "createDate"),
      running: extractTag(block, "running") === "true",
    };
  });
}

async function resolveDirectMp4Url(playbackUrl: string): Promise<string> {
  try {
    const res = await fetch(playbackUrl, {
      headers: { "User-Agent": "Aeorax-Migration/1.0" },
      cache: "no-store",
    });
    if (res.ok) {
      const html = await res.text();
      const match = html.match(/<source[^>]+src=["']([^"']+\.mp4)["']/i);
      if (match) {
        return new URL(match[1], playbackUrl.endsWith("/") ? playbackUrl : `${playbackUrl}/`).toString();
      }
    }
  } catch {
    // Fall back to standard BBB video-0.mp4 path
  }
  return new URL("video-0.mp4", playbackUrl.endsWith("/") ? playbackUrl : `${playbackUrl}/`).toString();
}

async function getOrCreateCourseRoom(collegeId: string, courseName: string) {
  const cleanName = (courseName || "General Classes").trim().slice(0, 120);
  const slugBase = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "general-classes";

  const existing = await prisma.room.findFirst({
    where: { collegeId, slug: slugBase },
  });
  if (existing) return existing;

  let creator = await prisma.user.findFirst({ where: { collegeId } });
  if (!creator) {
    const college = await prisma.college.findUnique({ where: { id: collegeId } });
    creator = await prisma.user.create({
      data: {
        collegeId,
        email: college?.contactEmail || `admin-${collegeId}@aeorax.local`,
        name: `${college?.name || "College"} Admin`,
        role: "COLLEGE_ADMIN",
        passwordHash: "managed",
      },
    });
  }

  return prisma.room.create({
    data: {
      collegeId,
      creatorId: creator.id,
      name: cleanName,
      slug: slugBase,
    },
  });
}

const activeMigrationWorkers = new Set<string>();
const MIGRATION_CONCURRENCY = 4;

async function claimNextPendingItem(jobId: string) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = await prisma.migrationItem.findFirst({
      where: { jobId, status: "PENDING" },
      orderBy: { startTimeMs: "desc" },
    });
    if (!candidate) return null;

    const claimed = await prisma.migrationItem.updateMany({
      where: { id: candidate.id, status: "PENDING" },
      data: { status: "DOWNLOADING", errorMessage: null },
    });
    if (claimed.count === 1) return candidate;
  }
  return null;
}

/**
 * Background worker that transfers pending MigrationItems for a MigrationJob
 * into Cloudflare R2 in parallel (4 concurrent streams) and upserts Recording rows.
 */
export function startMigrationWorker(jobId: string): void {
  if (activeMigrationWorkers.has(jobId)) return;
  activeMigrationWorkers.add(jobId);

  (async () => {
    try {
      const initialJob = await prisma.migrationJob.update({
        where: { id: jobId },
        data: { status: "RUNNING" },
        include: { college: { select: { recordingRetentionDays: true } } },
      });

      const retentionDays = initialJob.college?.recordingRetentionDays ?? 90;
      const r2Config = getR2Config();
      const r2Client = getR2Client();

      const runWorkerLane = async () => {
        while (true) {
          const job = await prisma.migrationJob.findUnique({ where: { id: jobId } });
          if (!job || job.status === "PAUSED") break;

          const nextItem = await claimNextPendingItem(jobId);
          if (!nextItem) break;

          try {
            const mp4Url = await resolveDirectMp4Url(nextItem.playbackUrl);
            const videoRes = await fetch(mp4Url, {
              headers: { "User-Agent": "Aeorax-Migration/1.0" },
            });
            if (!videoRes.ok) {
              throw new Error(`Download failed: HTTP ${videoRes.status}`);
            }

            const arrayBuf = await videoRes.arrayBuffer();
            const buffer = Buffer.from(arrayBuf);
            const sizeBytes = BigInt(buffer.byteLength);
            const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
            const r2Key = `${job.collegeSlug}/recordings/${nextItem.bbbRecordId}/video-0.mp4`;

            await prisma.migrationItem.update({
              where: { id: nextItem.id },
              data: { status: "UPLOADING", sizeBytes, r2Key },
            });

            await r2Client.send(
              new PutObjectCommand({
                Bucket: r2Config.bucketName,
                Key: r2Key,
                Body: buffer,
                ContentType: "video/mp4",
              })
            );

            const room = await getOrCreateCourseRoom(
              job.collegeId,
              nextItem.courseName || "General Classes"
            );
            const publishedAt =
              nextItem.startTimeMs > BigInt(0)
                ? new Date(Number(nextItem.startTimeMs))
                : new Date();
            const expiresAt =
              retentionDays > 0
                ? new Date(publishedAt.getTime() + retentionDays * 86400_000)
                : null;

            await prisma.recording.upsert({
              where: { bbbRecordId: nextItem.bbbRecordId },
              create: {
                collegeId: job.collegeId,
                roomId: room.id,
                bbbRecordId: nextItem.bbbRecordId,
                title: nextItem.title,
                durationSeconds: nextItem.durationSeconds,
                sizeBytes,
                r2Key,
                r2Bucket: r2Config.bucketName,
                checksumSha256: sha256,
                courseName: nextItem.courseName,
                originServer: nextItem.originServer,
                participants: nextItem.participants,
                sourceServerId: job.sourceId,
                metadataJson: nextItem.metadataJson,
                status: "IMPORTED",
                publishedAt,
                expiresAt,
                playableUrl: `https://${r2Config.bucketName}.r2.cloudflarestorage.com/${r2Key}`,
              },
              update: {
                collegeId: job.collegeId,
                roomId: room.id,
                title: nextItem.title,
                durationSeconds: nextItem.durationSeconds,
                sizeBytes,
                r2Key,
                r2Bucket: r2Config.bucketName,
                checksumSha256: sha256,
                courseName: nextItem.courseName,
                originServer: nextItem.originServer,
                participants: nextItem.participants,
                sourceServerId: job.sourceId,
                metadataJson: nextItem.metadataJson,
                status: "IMPORTED",
                publishedAt,
                expiresAt,
              },
            });

            await prisma.quotaLedger.create({
              data: {
                collegeId: job.collegeId,
                eventType: "RECORDING_MIGRATED_TO_R2",
                storageDeltaBytes: sizeBytes,
                activeRoomsSnapshot: 0,
                activeParticipantsSnapshot: 0,
              },
            });

            await prisma.migrationItem.update({
              where: { id: nextItem.id },
              data: { status: "COMPLETED" },
            });

            await prisma.migrationJob.update({
              where: { id: jobId },
              data: {
                completedCount: { increment: 1 },
                transferredBytes: { increment: sizeBytes },
              },
            });
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : "Transfer error";
            await prisma.migrationItem.update({
              where: { id: nextItem.id },
              data: { status: "FAILED", errorMessage: message },
            });
            await prisma.migrationJob.update({
              where: { id: jobId },
              data: { failedCount: { increment: 1 } },
            });
          }
        }
      };

      await Promise.all(
        Array.from({ length: MIGRATION_CONCURRENCY }, () => runWorkerLane())
      );

      const finalJob = await prisma.migrationJob.findUnique({ where: { id: jobId } });
      if (finalJob && finalJob.status === "RUNNING") {
        const remaining = await prisma.migrationItem.count({
          where: { jobId, status: "PENDING" },
        });
        if (remaining === 0) {
          await prisma.migrationJob.update({
            where: { id: jobId },
            data: {
              status:
                finalJob.failedCount > 0 && finalJob.completedCount === 0
                  ? "FAILED"
                  : "COMPLETED",
            },
          });
        }
      }
    } finally {
      activeMigrationWorkers.delete(jobId);
    }
  })().catch((err) => {
    console.error(`Migration worker error (${jobId}):`, err);
    activeMigrationWorkers.delete(jobId);
  });
}
