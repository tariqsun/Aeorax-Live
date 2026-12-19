import { NextRequest, NextResponse } from "next/server";
import { Client } from "ssh2";
import { prisma, ensureDatabaseSchema } from "@/lib/prisma";
import { createPresignedDownloadUrl, uploadObjectToR2 } from "@/lib/r2";

export const dynamic = "force-dynamic";

const SETTING_KEY_R2 = "DEFAULT_PRESENTATION_R2_KEY";
const SETTING_KEY_NAME = "DEFAULT_PRESENTATION_FILENAME";
const DEFAULT_R2_KEY = "branding/default-presentation.pdf";

async function deployPdfOverSsh(
  ipAddress: string,
  sshPort: number,
  sshUser: string,
  sshPassword: string,
  pdfBuffer: Buffer
): Promise<{ ok: boolean; message: string }> {
  return new Promise((resolve) => {
    const conn = new Client();
    const timer = setTimeout(() => {
      conn.end();
      resolve({ ok: false, message: "SSH timeout" });
    }, 25000);

    conn
      .on("ready", () => {
        conn.sftp((err, sftp) => {
          if (err) {
            clearTimeout(timer);
            conn.end();
            resolve({ ok: false, message: `SFTP error: ${err.message}` });
            return;
          }

          const remotePath = "/var/www/bigbluebutton-default/assets/default.pdf";
          const writeStream = sftp.createWriteStream(remotePath, { mode: 0o644 });
          writeStream.on("error", (wErr: Error) => {
            clearTimeout(timer);
            conn.end();
            resolve({ ok: false, message: `Write error: ${wErr.message}` });
          });
          writeStream.on("close", () => {
            clearTimeout(timer);
            conn.end();
            resolve({ ok: true, message: "Deployed to /var/www/bigbluebutton-default/assets/default.pdf" });
          });
          writeStream.end(pdfBuffer);
        });
      })
      .on("error", (cErr) => {
        clearTimeout(timer);
        resolve({ ok: false, message: `SSH error: ${cErr.message}` });
      })
      .connect({
        host: ipAddress,
        port: sshPort || 22,
        username: sshUser || "root",
        password: sshPassword,
        readyTimeout: 15000,
      });
  });
}

export async function GET() {
  try {
    await ensureDatabaseSchema();
    const [keySetting, nameSetting] = await Promise.all([
      prisma.systemSetting.findUnique({ where: { key: SETTING_KEY_R2 } }),
      prisma.systemSetting.findUnique({ where: { key: SETTING_KEY_NAME } }),
    ]);

    if (!keySetting?.value) {
      return NextResponse.json({ success: true, configured: false });
    }

    const { url: previewUrl } = await createPresignedDownloadUrl(keySetting.value, 3600);
    return NextResponse.json({
      success: true,
      configured: true,
      r2Key: keySetting.value,
      filename: nameSetting?.value || "default.pdf",
      previewUrl,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to fetch default presentation";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    await ensureDatabaseSchema();
    const formData = await req.formData();
    const file = formData.get("file");

    if (!file || !(file instanceof File)) {
      return NextResponse.json(
        { success: false, error: "Please attach a PDF file" },
        { status: 400 }
      );
    }

    const filename = file.name || "default.pdf";
    if (!filename.toLowerCase().endsWith(".pdf") && file.type !== "application/pdf") {
      return NextResponse.json(
        { success: false, error: "Only PDF files are supported for BBB default whiteboard presentation" },
        { status: 400 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    await uploadObjectToR2(DEFAULT_R2_KEY, buffer, "application/pdf", {
      originalFilename: filename,
      updatedAt: new Date().toISOString(),
    });

    await Promise.all([
      prisma.systemSetting.upsert({
        where: { key: SETTING_KEY_R2 },
        create: {
          key: SETTING_KEY_R2,
          value: DEFAULT_R2_KEY,
          description: "Cloudflare R2 key for default BigBlueButton whiteboard presentation PDF",
        },
        update: { value: DEFAULT_R2_KEY },
      }),
      prisma.systemSetting.upsert({
        where: { key: SETTING_KEY_NAME },
        create: {
          key: SETTING_KEY_NAME,
          value: filename,
          description: "Original filename for default presentation PDF",
        },
        update: { value: filename },
      }),
    ]);

    // Deploy to all BBB nodes with SSH credentials so both single-node & Scalelite meetings get it
    const nodes = await prisma.node.findMany({
      select: { id: true, fqdn: true, ipAddress: true, sshPort: true, sshPassword: true },
    });

    const nodeResults = await Promise.all(
      nodes.map(async (n) => {
        if (!n.ipAddress || !n.sshPassword) {
          return {
            fqdn: n.fqdn,
            ok: false,
            message: "Skipped SSH deploy (no stored SSH password; R2 fallback active)",
          };
        }
        const res = await deployPdfOverSsh(
          n.ipAddress,
          n.sshPort,
          "root",
          n.sshPassword,
          buffer
        );
        return { fqdn: n.fqdn, ...res };
      })
    );

    const { url: previewUrl } = await createPresignedDownloadUrl(DEFAULT_R2_KEY, 3600);

    return NextResponse.json({
      success: true,
      filename,
      r2Key: DEFAULT_R2_KEY,
      previewUrl,
      nodeResults,
      message: `Default presentation "${filename}" saved to R2 and pushed to ${nodeResults.filter((r) => r.ok).length}/${nodes.length} BBB nodes.`,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to upload default presentation";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
