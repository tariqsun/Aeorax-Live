import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, ensureDatabaseSchema } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const SCALELITE_BASE_URL = (
  process.env.SCALELITE_API_URL || "https://bbb.nesthost.net/bigbluebutton/api"
).replace(/\/+$/, "");

const SCALELITE_SECRET =
  process.env.SCALELITE_SHARED_SECRET || "aeorax_scalelite_master_secret_2026";

function resolveUpstreamSecret(baseUrl: string): string {
  if (baseUrl.includes("node1.nesthost.net")) {
    return process.env.NODE1_SHARED_SECRET || "JrenQwLngjSY7ApXWzpQvyFz36Z4oaSO7G4eJcKY";
  }
  if (baseUrl.includes("node2.nesthost.net")) {
    return process.env.NODE2_SHARED_SECRET || "rxHrPQPEvbFtovVJqnQaCyGsLcyzAtMku9XBqmtIY";
  }
  return SCALELITE_SECRET;
}

const UPSTREAM_SIGNING_SECRET = resolveUpstreamSecret(SCALELITE_BASE_URL);

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function bbbXmlError(messageKey: string, message: string, status = 200): NextResponse {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<response>
  <returncode>FAILED</returncode>
  <messageKey>${escapeXml(messageKey)}</messageKey>
  <message>${escapeXml(message)}</message>
</response>`;
  return new NextResponse(xml, {
    status,
    headers: { "Content-Type": "text/xml; charset=utf-8" },
  });
}

function extractTag(xml: string, tag: string): string {
  const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, "i"));
  if (!match) return "";
  return match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim();
}

/**
 * Strip `checksum=...` from raw query string without altering encoding of other params.
 */
function stripChecksumFromQuery(rawSearch: string): { cleanQuery: string; checksum: string } {
  const stripped = rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch;
  if (!stripped) return { cleanQuery: "", checksum: "" };
  let checksum = "";
  const kept: string[] = [];
  for (const part of stripped.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const key = eq >= 0 ? part.slice(0, eq) : part;
    const val = eq >= 0 ? part.slice(eq + 1) : "";
    if (key === "checksum") {
      checksum = decodeURIComponent(val).trim().toLowerCase();
    } else {
      kept.push(part);
    }
  }
  return { cleanQuery: kept.join("&"), checksum };
}

function computeDigest(algo: "sha1" | "sha256" | "sha512", input: string): string {
  return crypto.createHash(algo).update(input).digest("hex").toLowerCase();
}

function verifyChecksum(
  call: string,
  cleanQuery: string,
  providedChecksum: string,
  candidateSecrets: string[]
): boolean {
  if (!providedChecksum) return false;
  let algo: "sha1" | "sha256" | "sha512" | null = null;
  if (providedChecksum.length === 40) algo = "sha1";
  else if (providedChecksum.length === 64) algo = "sha256";
  else if (providedChecksum.length === 128) algo = "sha512";
  if (!algo) return false;

  const providedBuf = Buffer.from(providedChecksum, "utf8");
  for (const secret of candidateSecrets) {
    if (!secret) continue;
    const expected = computeDigest(algo, call + cleanQuery + secret);
    const expectedBuf = Buffer.from(expected, "utf8");
    if (expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      return true;
    }
  }
  return false;
}

function signScaleliteUrl(call: string, cleanQuery: string): string {
  const checksum = computeDigest("sha1", call + cleanQuery + UPSTREAM_SIGNING_SECRET);
  return cleanQuery
    ? `${SCALELITE_BASE_URL}/${call}?${cleanQuery}&checksum=${checksum}`
    : `${SCALELITE_BASE_URL}/${call}?checksum=${checksum}`;
}

function resolvePublicOrigin(req: NextRequest): string {
  const proto = req.headers.get("x-forwarded-proto") || "https";
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "panel.nesthost.net";
  return `${proto}://${host}`;
}

function buildRecordingXml(
  rec: {
    bbbRecordId: string;
    title: string;
    courseName: string | null;
    originServer: string | null;
    durationSeconds: number;
    participants: number;
    sizeBytes: bigint;
    publishedAt: Date | null;
    createdAt: Date;
    metadataJson: string | null;
  },
  collegeSlug: string,
  publicOrigin: string,
  hashToMeetingId: Map<string, string>
): string {
  const recordId = rec.bbbRecordId;
  const dashIdx = recordId.lastIndexOf("-");
  const hashPrefix = dashIdx > 0 ? recordId.slice(0, dashIdx) : recordId;

  let metaObj: Record<string, string> = {};
  if (rec.metadataJson) {
    try {
      const parsed = JSON.parse(rec.metadataJson);
      if (parsed && typeof parsed === "object") {
        metaObj = parsed as Record<string, string>;
      }
    } catch {
      metaObj = {};
    }
  }

  const meetingId = hashToMeetingId.get(hashPrefix) || metaObj.meetingId || hashPrefix;
  const startMs = (rec.publishedAt || rec.createdAt).getTime();
  const durationSec = Math.max(0, rec.durationSeconds || 0);
  const endMs = startMs + durationSec * 1000;
  const lengthMin = Math.max(1, Math.round(durationSec / 60));
  const playbackUrl = `${publicOrigin}/api/bbb/${encodeURIComponent(collegeSlug)}/playback/${encodeURIComponent(recordId)}`;
  const courseName = rec.courseName || metaObj.courseName || "";
  const originServer = rec.originServer || metaObj.originServer || "";
  const contextLabel = metaObj.contextLabel || "";

  return `    <recording>
      <recordID>${escapeXml(recordId)}</recordID>
      <meetingID>${escapeXml(meetingId)}</meetingID>
      <internalMeetingID>${escapeXml(recordId)}</internalMeetingID>
      <name>${escapeXml(rec.title || "Classroom Recording")}</name>
      <isBreakout>false</isBreakout>
      <published>true</published>
      <state>published</state>
      <startTime>${startMs}</startTime>
      <endTime>${endMs}</endTime>
      <participants>${rec.participants || 0}</participants>
      <rawSize>${rec.sizeBytes.toString()}</rawSize>
      <size>${rec.sizeBytes.toString()}</size>
      <metadata>
        <meetingId>${escapeXml(meetingId)}</meetingId>
        <meetingName>${escapeXml(rec.title || "Classroom Recording")}</meetingName>
        ${courseName ? `<bbb-context>${escapeXml(courseName)}</bbb-context>` : ""}
        ${contextLabel ? `<bbb-context-label>${escapeXml(contextLabel)}</bbb-context-label>` : ""}
        ${originServer ? `<bbb-origin-server-name>${escapeXml(originServer)}</bbb-origin-server-name>` : ""}
      </metadata>
      <playback>
        <format>
          <type>presentation</type>
          <url>${escapeXml(playbackUrl)}</url>
          <processingTime>0</processingTime>
          <length>${lengthMin}</length>
          <size>${rec.sizeBytes.toString()}</size>
        </format>
        <format>
          <type>video</type>
          <url>${escapeXml(playbackUrl)}</url>
          <processingTime>0</processingTime>
          <length>${lengthMin}</length>
          <size>${rec.sizeBytes.toString()}</size>
        </format>
      </playback>
    </recording>`;
}

async function handleGetRecordings(
  req: NextRequest,
  college: { id: string; slug: string },
  cleanQuery: string
): Promise<NextResponse> {
  const params = new URLSearchParams(cleanQuery);
  const meetingIdParam = (params.get("meetingID") || "").trim();
  const recordIdParam = (params.get("recordID") || "").trim();
  const stateParam = (params.get("state") || "").trim().toLowerCase();

  // If Moodle specifically requests only "processing" or "deleted", our R2 records are already published
  const requestedStates = stateParam
    ? stateParam.split(",").map((s) => s.trim()).filter(Boolean)
    : [];
  const wantsOnlyNonPublished =
    requestedStates.length > 0 &&
    !requestedStates.includes("published") &&
    !requestedStates.includes("any");

  const requestedRecordIds = recordIdParam
    ? recordIdParam.split(",").map((s) => s.trim()).filter(Boolean)
    : [];

  const requestedMeetingIds = meetingIdParam
    ? meetingIdParam.split(",").map((s) => s.trim()).filter(Boolean)
    : [];

  const hashToMeetingId = new Map<string, string>();
  for (const mid of requestedMeetingIds) {
    hashToMeetingId.set(computeDigest("sha1", mid), mid);
  }

  let r2Records: Array<{
    bbbRecordId: string;
    title: string;
    courseName: string | null;
    originServer: string | null;
    durationSeconds: number;
    participants: number;
    sizeBytes: bigint;
    publishedAt: Date | null;
    createdAt: Date;
    metadataJson: string | null;
  }> = [];

  if (!wantsOnlyNonPublished) {
    const orFilters: Array<Record<string, unknown>> = [];

    if (requestedRecordIds.length > 0) {
      orFilters.push({ bbbRecordId: { in: requestedRecordIds } });
    }

    if (requestedMeetingIds.length > 0) {
      for (const mid of requestedMeetingIds) {
        const sha1Prefix = computeDigest("sha1", mid);
        orFilters.push({ bbbRecordId: { startsWith: `${sha1Prefix}-` } });
        orFilters.push({ metadataJson: { contains: mid } });
      }
    }

    r2Records = await prisma.recording.findMany({
      where: {
        collegeId: college.id,
        status: { not: "PRUNED" },
        ...(orFilters.length > 0 ? { OR: orFilters } : {}),
      },
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
      take: 500,
      select: {
        bbbRecordId: true,
        title: true,
        courseName: true,
        originServer: true,
        durationSeconds: true,
        participants: true,
        sizeBytes: true,
        publishedAt: true,
        createdAt: true,
        metadataJson: true,
      },
    });
  }

  const publicOrigin = resolvePublicOrigin(req);
  const seenIds = new Set<string>();
  const xmlBlocks: string[] = [];

  for (const rec of r2Records) {
    if (seenIds.has(rec.bbbRecordId)) continue;
    seenIds.add(rec.bbbRecordId);
    xmlBlocks.push(buildRecordingXml(rec, college.slug, publicOrigin, hashToMeetingId));
  }

  // Merge any live/unmigrated recordings from Scalelite
  try {
    const scUrl = signScaleliteUrl("getRecordings", cleanQuery);
    const scRes = await fetch(scUrl, {
      headers: { Accept: "application/xml" },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (scRes.ok) {
      const scXml = await scRes.text();
      if (extractTag(scXml, "returncode") === "SUCCESS") {
        const liveBlocks = scXml.match(/<recording>[\s\S]*?<\/recording>/g) || [];
        for (const block of liveBlocks) {
          const rid = extractTag(block, "recordID");
          if (!rid || seenIds.has(rid)) continue;
          seenIds.add(rid);
          xmlBlocks.push(block);
        }
      }
    }
  } catch (err) {
    console.warn("Scalelite getRecordings merge skipped:", err);
  }

  if (xmlBlocks.length === 0) {
    const emptyXml = `<?xml version="1.0" encoding="UTF-8"?>
<response>
  <returncode>SUCCESS</returncode>
  <recordings>
  </recordings>
  <messageKey>noRecordings</messageKey>
  <message>There are no recordings for the meetings</message>
</response>`;
    return new NextResponse(emptyXml, {
      status: 200,
      headers: { "Content-Type": "text/xml; charset=utf-8" },
    });
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<response>
  <returncode>SUCCESS</returncode>
  <recordings>
${xmlBlocks.join("\n")}
  </recordings>
</response>`;

  return new NextResponse(xml, {
    status: 200,
    headers: { "Content-Type": "text/xml; charset=utf-8" },
  });
}

async function handleBbbProxy(
  req: NextRequest,
  context: { params: { collegeSlug: string; call?: string[] } }
): Promise<NextResponse> {
  try {
    await ensureDatabaseSchema();
    const { collegeSlug, call: callSegments } = context.params;
    const call = (callSegments && callSegments[0] ? callSegments[0] : "").trim();

    const college = await prisma.college.findUnique({
      where: { slug: collegeSlug },
      select: { id: true, slug: true, apiSecret: true, status: true },
    });

    if (!college) {
      return bbbXmlError("invalidCollege", `College '${collegeSlug}' not found`, 404);
    }

    if (college.status === "SUSPENDED") {
      return bbbXmlError("collegeSuspended", "This college account is suspended", 403);
    }

    // Base API health check (Moodle calls GET /bigbluebutton/api/)
    if (!call) {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<response>
  <returncode>SUCCESS</returncode>
  <version>2.0</version>
</response>`;
      return new NextResponse(xml, {
        status: 200,
        headers: { "Content-Type": "text/xml; charset=utf-8" },
      });
    }

    const { cleanQuery, checksum } = stripChecksumFromQuery(req.nextUrl.search);
    const candidateSecrets = [college.apiSecret, SCALELITE_SECRET, UPSTREAM_SIGNING_SECRET].filter(Boolean);

    if (!verifyChecksum(call, cleanQuery, checksum, candidateSecrets)) {
      return bbbXmlError("checksumError", "You did not pass the checksum security check");
    }

    // Hybrid getRecordings: Cloudflare R2 (college-scoped) + live Scalelite
    if (call === "getRecordings") {
      return await handleGetRecordings(req, college, cleanQuery);
    }

    const upstreamUrl = signScaleliteUrl(call, cleanQuery);

    // Browser join redirects straight to Scalelite so BBB session cookies/HTML5 client work
    if (call === "join" && req.method === "GET") {
      return NextResponse.redirect(upstreamUrl, { status: 302 });
    }

    // Transparently forward all other BBB API calls (create, isMeetingRunning, getMeetingInfo, etc.)
    const headers: Record<string, string> = { Accept: "application/xml" };
    let body: BodyInit | undefined;
    if (req.method === "POST") {
      const ct = req.headers.get("content-type");
      if (ct) headers["Content-Type"] = ct;
      body = await req.arrayBuffer();
    }

    const upstreamRes = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body,
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });

    if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
      const location = upstreamRes.headers.get("location");
      if (location) {
        return NextResponse.redirect(location, { status: upstreamRes.status });
      }
    }

    const text = await upstreamRes.text();
    return new NextResponse(text, {
      status: upstreamRes.status,
      headers: {
        "Content-Type": upstreamRes.headers.get("content-type") || "text/xml; charset=utf-8",
      },
    });
  } catch (err) {
    console.error("BBB proxy error:", err);
    return bbbXmlError(
      "proxyError",
      err instanceof Error ? err.message : "Failed to process BigBlueButton API request",
      500
    );
  }
}

export async function GET(
  req: NextRequest,
  context: { params: { collegeSlug: string; call?: string[] } }
) {
  return handleBbbProxy(req, context);
}

export async function POST(
  req: NextRequest,
  context: { params: { collegeSlug: string; call?: string[] } }
) {
  return handleBbbProxy(req, context);
}
