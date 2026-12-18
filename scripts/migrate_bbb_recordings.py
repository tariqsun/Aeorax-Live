#!/usr/bin/env python3
"""
Aeorax Live - External BigBlueButton Recording Migration Script
Migrates published BBB recordings to Cloudflare R2 and Aeorax Panel
using only the BBB API (no root/SSH access to the old BBB server required).

Usage examples:
  # Dry run: list & count recordings for a specific origin
  python3 scripts/migrate_bbb_recordings.py \
    --bbb-url "https://lb.aeoraxlive.com/bigbluebutton/api/" \
    --bbb-secret "<SECRET>" \
    --origin "lms.central-college.ca" \
    --college-slug "new-client-slug" \
    --dry-run

  # Migrate first 5 recordings to Aeorax Panel + R2
  python3 scripts/migrate_bbb_recordings.py \
    --bbb-url "https://lb.aeoraxlive.com/bigbluebutton/api/" \
    --bbb-secret "<SECRET>" \
    --origin "lms.central-college.ca" \
    --college-slug "new-client-slug" \
    --panel-url "https://panel.nesthost.net" \
    --limit 5
"""

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path


DEFAULT_PANEL_URL = os.environ.get("AEORAX_PANEL_URL", "https://panel.nesthost.net")
DEFAULT_SHARED_SECRET = os.environ.get("SCALELITE_SHARED_SECRET", "")
USER_AGENT = "Aeorax-BBB-Migrator/1.0"


def bbb_api_url(base_url: str, call: str, query: str, secret: str) -> str:
    base = base_url.rstrip("/") + "/"
    checksum = hashlib.sha1((call + query + secret).encode("utf-8")).hexdigest()
    sep = "&" if query else ""
    return f"{base}{call}?{query}{sep}checksum={checksum}"


def fetch_recordings(bbb_url: str, secret: str, meeting_id: str = "") -> list[dict]:
    query = f"meetingID={urllib.parse.quote(meeting_id)}" if meeting_id else ""
    url = bbb_api_url(bbb_url, "getRecordings", query, secret)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as resp:
        xml_bytes = resp.read()

    root = ET.fromstring(xml_bytes)
    if root.findtext("returncode") != "SUCCESS":
        msg = root.findtext("message") or "Unknown BBB API error"
        raise RuntimeError(f"getRecordings failed: {msg}")

    results = []
    for rec in root.findall("./recordings/recording"):
        record_id = (rec.findtext("recordID") or "").strip()
        if not record_id:
            continue

        start_ms = int(rec.findtext("startTime") or 0)
        end_ms = int(rec.findtext("endTime") or 0)
        duration_sec = max(0, (end_ms - start_ms) // 1000) if end_ms > start_ms else 0

        origin = (rec.findtext("./metadata/bbb-origin-server-name") or "").strip()
        context = (rec.findtext("./metadata/bbb-context") or "").strip()
        name = (rec.findtext("name") or rec.findtext("./metadata/bbb-recording-name") or "Classroom Recording").strip()

        formats = []
        for fmt in rec.findall("./playback/format"):
            fmt_type = (fmt.findtext("type") or "").strip()
            fmt_url = (fmt.findtext("url") or "").strip()
            length_min = (fmt.findtext("length") or "0").strip()
            if fmt_url:
                formats.append({
                    "type": fmt_type,
                    "url": fmt_url,
                    "length_min": int(length_min) if length_min.isdigit() else 0,
                })

        if duration_sec == 0 and formats:
            duration_sec = formats[0]["length_min"] * 60

        results.append({
            "record_id": record_id,
            "meeting_id": (rec.findtext("meetingID") or "").strip(),
            "name": name,
            "origin": origin,
            "context": context,
            "start_ms": start_ms,
            "duration_sec": duration_sec,
            "formats": formats,
        })
    return results


def resolve_video_mp4_url(playback_url: str) -> str:
    """Resolve the direct MP4 URL from a BBB video playback page."""
    req = urllib.request.Request(playback_url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=20) as resp:
        html = resp.read().decode("utf-8", errors="ignore")

    match = re.search(r'<source[^>]+src=["\']([^"\']+\.mp4)["\']', html, re.IGNORECASE)
    if match:
        src = match.group(1)
        return urllib.parse.urljoin(playback_url.rstrip("/") + "/", src)

    # Standard BBB fallback
    return urllib.parse.urljoin(playback_url.rstrip("/") + "/", "video-0.mp4")


def download_file_with_sha256(url: str, dest_path: Path) -> tuple[int, str]:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    sha256 = hashlib.sha256()
    total = 0
    with urllib.request.urlopen(req, timeout=120) as resp, open(dest_path, "wb") as f:
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            f.write(chunk)
            sha256.update(chunk)
            total += len(chunk)
    return total, sha256.hexdigest()


def upload_to_r2_via_panel(panel_url: str, r2_key: str, file_path: Path) -> None:
    presign_req = urllib.request.Request(
        f"{panel_url.rstrip('/')}/api/storage/r2",
        data=json.dumps({
            "action": "presign-upload",
            "key": r2_key,
            "contentType": "video/mp4",
            "expiresInSeconds": 3600,
        }).encode("utf-8"),
        headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
    )
    with urllib.request.urlopen(presign_req, timeout=20) as resp:
        presign_data = json.loads(resp.read().decode("utf-8"))
        upload_url = presign_data.get("url")

    if not upload_url:
        raise RuntimeError(f"Failed to obtain presigned R2 upload URL: {presign_data}")

    size = file_path.stat().st_size
    with open(file_path, "rb") as f:
        put_req = urllib.request.Request(
            upload_url,
            data=f,
            method="PUT",
            headers={
                "Content-Type": "video/mp4",
                "Content-Length": str(size),
            },
        )
        with urllib.request.urlopen(put_req, timeout=600) as put_resp:
            if put_resp.status not in (200, 201, 204):
                raise RuntimeError(f"R2 upload returned HTTP {put_resp.status}")


def ingest_recording(
    panel_url: str,
    shared_secret: str,
    college_slug: str,
    rec: dict,
    r2_key: str,
    size_bytes: int,
    sha256_hex: str,
) -> dict:
    payload = {
        "bbbRecordId": rec["record_id"],
        "collegeSlug": college_slug,
        "title": rec["name"],
        "durationSeconds": rec["duration_sec"],
        "sizeBytes": size_bytes,
        "r2Key": r2_key,
        "checksumSha256": sha256_hex,
    }
    if shared_secret:
        payload["sharedSecret"] = shared_secret

    req = urllib.request.Request(
        f"{panel_url.rstrip('/')}/api/recordings/ingest",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main() -> int:
    parser = argparse.ArgumentParser(description="Migrate external BBB recordings to Aeorax R2")
    parser.add_argument("--bbb-url", required=True, help="Source BBB API URL (e.g. https://lb.aeoraxlive.com/bigbluebutton/api/)")
    parser.add_argument("--bbb-secret", required=True, help="Source BBB shared secret")
    parser.add_argument("--college-slug", required=True, help="Target collegeSlug on Aeorax Live (can be a brand new name)")
    parser.add_argument("--origin", default="", help="Optional filter by metadata bbb-origin-server-name")
    parser.add_argument("--context", default="", help="Optional filter by metadata bbb-context (substring match)")
    parser.add_argument("--meeting-id", default="", help="Optional filter by meetingID")
    parser.add_argument("--panel-url", default=DEFAULT_PANEL_URL, help="Aeorax Panel base URL")
    parser.add_argument("--panel-secret", default=DEFAULT_SHARED_SECRET, help="Aeorax ingest shared secret")
    parser.add_argument("--limit", type=int, default=0, help="Max recordings to process (0 = all)")
    parser.add_argument("--state-file", default=".bbb_migration_done.txt", help="File tracking completed recordIDs for resume")
    parser.add_argument("--dry-run", action="store_true", help="List matching recordings without downloading/uploading")
    args = parser.parse_args()

    print(f"Fetching recordings from {args.bbb_url} ...")
    recordings = fetch_recordings(args.bbb_url, args.bbb_secret, args.meeting_id)

    filtered = []
    for rec in recordings:
        if args.origin and rec["origin"].lower() != args.origin.lower():
            continue
        if args.context and args.context.lower() not in rec["context"].lower():
            continue
        filtered.append(rec)

    state_path = Path(args.state_file)
    done_ids = set(state_path.read_text().splitlines()) if state_path.exists() else set()
    pending = [r for r in filtered if r["record_id"] not in done_ids]

    print(f"Total fetched: {len(recordings)} | Matched filters: {len(filtered)} | Already migrated: {len(filtered) - len(pending)} | Pending: {len(pending)}")

    if args.limit > 0:
        pending = pending[: args.limit]
        print(f"Applying --limit {args.limit}: processing {len(pending)} recordings.")

    if args.dry_run:
        for i, rec in enumerate(pending[:20], 1):
            fmt_str = ", ".join(f"{f['type']} ({f['length_min']}m)" for f in rec["formats"])
            print(f"  {i}. [{rec['origin']}] {rec['name']} | {rec['record_id']} | {fmt_str}")
        if len(pending) > 20:
            print(f"  ... and {len(pending) - 20} more.")
        return 0

    migrated = 0
    failed = 0
    for idx, rec in enumerate(pending, 1):
        video_fmt = next((f for f in rec["formats"] if f["type"] == "video"), rec["formats"][0] if rec["formats"] else None)
        if not video_fmt:
            print(f"[{idx}/{len(pending)}] SKIP {rec['record_id']}: no playback format")
            continue

        print(f"[{idx}/{len(pending)}] Migrating '{rec['name']}' ({rec['record_id']}) -> college '{args.college_slug}'...")
        try:
            mp4_url = resolve_video_mp4_url(video_fmt["url"])
            r2_key = f"{args.college_slug}/recordings/{rec['record_id']}/video-0.mp4"

            with tempfile.NamedTemporaryFile(suffix=".mp4", delete=True) as tmp:
                tmp_path = Path(tmp.name)
                size_bytes, sha256_hex = download_file_with_sha256(mp4_url, tmp_path)
                print(f"   Downloaded {size_bytes / (1024 * 1024):.1f} MB -> uploading to R2 ({r2_key})...")
                upload_to_r2_via_panel(args.panel_url, r2_key, tmp_path)

            res = ingest_recording(
                args.panel_url,
                args.panel_secret,
                args.college_slug,
                rec,
                r2_key,
                size_bytes,
                sha256_hex,
            )
            if not res.get("success"):
                raise RuntimeError(f"Ingest failed: {res}")

            with open(state_path, "a", encoding="utf-8") as sf:
                sf.write(rec["record_id"] + "\n")
            migrated += 1
            print("   OK.")
        except Exception as exc:
            failed += 1
            print(f"   ERROR: {exc}", file=sys.stderr)

    print(f"Done. Migrated: {migrated}, Failed: {failed}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
