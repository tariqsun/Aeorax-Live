"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Calendar,
  CloudUpload,
  Database,
  Download,
  HardDrive,
  LayoutGrid,
  Link2,
  List,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Loader2,
} from "lucide-react";

interface CollegeOption {
  id: string;
  name: string;
  slug: string;
}

interface MigrationSource {
  id: string;
  name: string;
  bbbUrl: string;
  status: string;
  totalRecordings: number;
  lastCheckedAt: string | null;
}

interface ScannedRecording {
  recordId: string;
  meetingId: string;
  title: string;
  courseName: string;
  originServer: string;
  startTimeMs: number;
  durationSeconds: number;
  participants: number;
  playbackUrl: string;
  metadataJson: string;
  sourceId: string;
  sourceName: string;
  alreadyImported: boolean;
}

interface ScannedServerResult {
  sourceId: string;
  sourceName: string;
  originCounts: Record<string, number>;
  courseCounts: Record<string, number>;
  liveMeetings: Array<{
    meetingId: string;
    meetingName: string;
    courseName: string;
    originServer: string;
    participantCount: number;
  }>;
  recordings: ScannedRecording[];
}

interface MigrationJobItem {
  id: string;
  bbbRecordId: string;
  title: string;
  courseName: string | null;
  originServer: string | null;
  durationSeconds: number;
  sizeBytes: number;
  status: string;
  errorMessage: string | null;
}

interface MigrationJob {
  id: string;
  sourceId: string;
  collegeId: string;
  collegeSlug: string;
  originFilter: string | null;
  status: string;
  totalCount: number;
  completedCount: number;
  failedCount: number;
  transferredBytes: number;
  createdAt: string;
  source: { id: string; name: string; bbbUrl: string };
  college: { id: string; name: string; slug: string };
  items: MigrationJobItem[];
}

interface PerCollegeStorage {
  collegeId: string;
  collegeName: string;
  collegeSlug: string;
  recordingCount: number;
  totalBytes: number;
  limitBytes: number;
  recordingRetentionDays: number;
}

interface ArchivedRecording {
  id: string;
  bbbRecordId: string;
  title: string;
  courseName: string;
  originServer: string | null;
  durationSeconds: number;
  sizeBytes: number;
  r2Key: string | null;
  publishedAt: string | null;
  expiresAt: string | null;
  college: { id: string; name: string; slug: string; recordingRetentionDays: number };
  streamUrl: string | null;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 MB";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function MigrationCenter({ colleges }: { colleges: CollegeOption[] }) {
  const [sources, setSources] = useState<MigrationSource[]>([]);
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newSecret, setNewSecret] = useState("");
  const [isAddingSource, setIsAddingSource] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);

  const [isScanning, setIsScanning] = useState(false);
  const [scanResults, setScanResults] = useState<ScannedServerResult[]>([]);
  const [originFilter, setOriginFilter] = useState<string>("ALL");
  const [courseFilter, setCourseFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedRecordIds, setSelectedRecordIds] = useState<Set<string>>(new Set());
  const [targetCollegeId, setTargetCollegeId] = useState<string>("");
  const [isStartingJob, setIsStartingJob] = useState(false);

  const [jobs, setJobs] = useState<MigrationJob[]>([]);
  const [totalR2Bytes, setTotalR2Bytes] = useState(0);
  const [totalR2Recordings, setTotalR2Recordings] = useState(0);
  const [perCollegeStorage, setPerCollegeStorage] = useState<PerCollegeStorage[]>([]);

  const [archivedRecordings, setArchivedRecordings] = useState<ArchivedRecording[]>([]);
  const [libraryCollegeFilter, setLibraryCollegeFilter] = useState<string>("ALL");
  const [librarySearch, setLibrarySearch] = useState<string>("");
  const [libraryDateFrom, setLibraryDateFrom] = useState<string>("");
  const [libraryDateTo, setLibraryDateTo] = useState<string>("");
  const [librarySizeFilter, setLibrarySizeFilter] = useState<string>("ALL");
  const [librarySort, setLibrarySort] = useState<string>("newest");
  const [libraryPage, setLibraryPage] = useState<number>(1);
  const [libraryPerPage, setLibraryPerPage] = useState<number>(12);
  const [libraryViewMode, setLibraryViewMode] = useState<"grid" | "list">("grid");
  const [libraryColumns, setLibraryColumns] = useState<2 | 3 | 4 | 5>(3);
  const dateFromRef = useRef<HTMLInputElement>(null);
  const dateToRef = useRef<HTMLInputElement>(null);
  const openDatePicker = (ref: React.RefObject<HTMLInputElement>) => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    if (typeof el.showPicker === "function") {
      try {
        el.showPicker();
      } catch {
        // ignore if browser blocks programmatic showPicker
      }
    }
  };
  const [libraryTotalCount, setLibraryTotalCount] = useState<number>(0);
  const [libraryTotalPages, setLibraryTotalPages] = useState<number>(1);
  const [selectedArchiveIds, setSelectedArchiveIds] = useState<Set<string>>(new Set());
  const [isDeletingArchive, setIsDeletingArchive] = useState(false);
  const [playingRecording, setPlayingRecording] = useState<ArchivedRecording | null>(null);

  useEffect(() => {
    if (!targetCollegeId && colleges.length > 0) {
      setTargetCollegeId(colleges[0].id);
    }
  }, [colleges, targetCollegeId]);

  const loadSources = useCallback(async () => {
    try {
      const res = await fetch("/api/migration/sources", { cache: "no-store" });
      const data = await res.json();
      if (data.success) {
        setSources(data.sources || []);
      }
    } catch {
      // ignore transient error
    }
  }, []);

  const loadJobsAndAnalytics = useCallback(async () => {
    try {
      const res = await fetch("/api/migration/jobs", { cache: "no-store" });
      const data = await res.json();
      if (data.success) {
        setJobs(data.jobs || []);
        setTotalR2Bytes(data.r2Analytics?.totalR2Bytes || 0);
        setTotalR2Recordings(data.r2Analytics?.totalR2Recordings || 0);
        setPerCollegeStorage(data.r2Analytics?.perCollegeStorage || []);
      }
    } catch {
      // ignore transient error
    }
  }, []);

  const loadArchivedRecordings = useCallback(async () => {
    try {
      const params = new URLSearchParams({
        page: String(libraryPage),
        limit: String(libraryPerPage),
        sort: librarySort,
        sizeFilter: librarySizeFilter,
      });
      if (libraryCollegeFilter !== "ALL") params.set("collegeId", libraryCollegeFilter);
      if (librarySearch.trim()) params.set("search", librarySearch.trim());
      if (libraryDateFrom) params.set("dateFrom", libraryDateFrom);
      if (libraryDateTo) params.set("dateTo", libraryDateTo);
      const res = await fetch(`/api/recordings?${params.toString()}`, { cache: "no-store" });
      const data = await res.json();
      if (data.success) {
        setArchivedRecordings(data.recordings || []);
        setLibraryTotalCount(data.totalCount ?? (data.recordings?.length || 0));
        setLibraryTotalPages(data.totalPages ?? 1);
      }
    } catch {
      // ignore transient error
    }
  }, [
    libraryCollegeFilter,
    librarySearch,
    libraryDateFrom,
    libraryDateTo,
    librarySizeFilter,
    librarySort,
    libraryPage,
    libraryPerPage,
  ]);

  useEffect(() => {
    loadSources();
    loadJobsAndAnalytics();
  }, [loadSources, loadJobsAndAnalytics]);

  useEffect(() => {
    loadArchivedRecordings();
  }, [loadArchivedRecordings]);

  // Poll live progress while any job is running or pending
  useEffect(() => {
    const hasActive = jobs.some((j) => j.status === "RUNNING" || j.status === "PENDING");
    if (!hasActive) return;
    const timer = setInterval(loadJobsAndAnalytics, 2500);
    return () => clearInterval(timer);
  }, [jobs, loadJobsAndAnalytics]);

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setSourceError(null);
    setIsAddingSource(true);
    try {
      const res = await fetch("/api/migration/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName, bbbUrl: newUrl, bbbSecret: newSecret }),
      });
      const data = await res.json();
      if (!data.success) {
        setSourceError(data.error || "Failed to connect server");
      } else {
        setNewName("");
        setNewUrl("");
        setNewSecret("");
        await loadSources();
        setSelectedSourceIds((prev) => [...prev, data.source.id]);
      }
    } catch (err: unknown) {
      setSourceError(err instanceof Error ? err.message : "Network error");
    } finally {
      setIsAddingSource(false);
    }
  };

  const handleDeleteSource = async (id: string) => {
    await fetch(`/api/migration/sources?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    setSelectedSourceIds((prev) => prev.filter((s) => s !== id));
    await loadSources();
  };

  const handleScanServers = async () => {
    if (selectedSourceIds.length === 0) return;
    setIsScanning(true);
    setSourceError(null);
    try {
      const res = await fetch("/api/migration/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceIds: selectedSourceIds }),
      });
      const data = await res.json();
      if (!data.success) {
        setSourceError(data.error || "Scan failed");
      } else {
        setScanResults(data.servers || []);
        setOriginFilter("ALL");
        setCourseFilter("ALL");
        setSelectedRecordIds(new Set());
        await loadSources();
      }
    } finally {
      setIsScanning(false);
    }
  };

  const allScannedRecordings = useMemo(
    () => scanResults.flatMap((s) => s.recordings),
    [scanResults]
  );

  const uniqueOrigins = useMemo(() => {
    const map: Record<string, number> = {};
    for (const r of allScannedRecordings) {
      map[r.originServer] = (map[r.originServer] || 0) + 1;
    }
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [allScannedRecordings]);

  const uniqueCourses = useMemo(() => {
    const map: Record<string, number> = {};
    for (const r of allScannedRecordings) {
      if (originFilter !== "ALL" && r.originServer !== originFilter) continue;
      map[r.courseName] = (map[r.courseName] || 0) + 1;
    }
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [allScannedRecordings, originFilter]);

  const filteredRecordings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allScannedRecordings.filter((r) => {
      if (originFilter !== "ALL" && r.originServer !== originFilter) return false;
      if (courseFilter !== "ALL" && r.courseName !== courseFilter) return false;
      if (
        q &&
        !r.title.toLowerCase().includes(q) &&
        !r.courseName.toLowerCase().includes(q) &&
        !r.recordId.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [allScannedRecordings, originFilter, courseFilter, searchQuery]);

  const toggleSelectAllFiltered = () => {
    const pendingFiltered = filteredRecordings.filter((r) => !r.alreadyImported);
    const allSelected =
      pendingFiltered.length > 0 &&
      pendingFiltered.every((r) => selectedRecordIds.has(r.recordId));
    const next = new Set(selectedRecordIds);
    if (allSelected) {
      pendingFiltered.forEach((r) => next.delete(r.recordId));
    } else {
      pendingFiltered.forEach((r) => next.add(r.recordId));
    }
    setSelectedRecordIds(next);
  };

  const handleStartMigration = async () => {
    if (!targetCollegeId || selectedRecordIds.size === 0) return;
    setIsStartingJob(true);
    try {
      const selectedRecs = allScannedRecordings.filter((r) =>
        selectedRecordIds.has(r.recordId)
      );
      // Group by sourceId so multi-server selections launch parallel jobs cleanly
      const bySource = new Map<string, ScannedRecording[]>();
      for (const rec of selectedRecs) {
        const list = bySource.get(rec.sourceId) || [];
        list.push(rec);
        bySource.set(rec.sourceId, list);
      }

      for (const [sourceId, recs] of bySource.entries()) {
        await fetch("/api/migration/jobs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sourceId,
            collegeId: targetCollegeId,
            originFilter: originFilter !== "ALL" ? originFilter : null,
            recordings: recs,
          }),
        });
      }
      setSelectedRecordIds(new Set());
      await loadJobsAndAnalytics();
    } finally {
      setIsStartingJob(false);
    }
  };

  const handleJobAction = async (jobId: string, action: "pause" | "resume" | "retry-failed") => {
    await fetch("/api/migration/jobs", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobId, action }),
    });
    await loadJobsAndAnalytics();
  };

  const handleRetentionChange = async (collegeId: string, days: number) => {
    await fetch("/api/colleges", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: collegeId, recordingRetentionDays: days }),
    });
    await loadJobsAndAnalytics();
  };

  const handleDeleteArchived = async (ids: string[]) => {
    if (ids.length === 0) return;
    setIsDeletingArchive(true);
    try {
      await fetch("/api/recordings", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      setSelectedArchiveIds(new Set());
      await Promise.all([loadArchivedRecordings(), loadJobsAndAnalytics()]);
    } finally {
      setIsDeletingArchive(false);
    }
  };

  const handlePruneExpired = async () => {
    setIsDeletingArchive(true);
    try {
      await fetch("/api/recordings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "prune-expired" }),
      });
      await Promise.all([loadArchivedRecordings(), loadJobsAndAnalytics()]);
    } finally {
      setIsDeletingArchive(false);
    }
  };

  return (
    <div className="min-w-0 w-full space-y-6">
      {/* Hero Banner */}
      <div className="glass-card rounded-2xl p-4 sm:p-5 bg-gradient-to-r from-blue-50 via-indigo-50/60 to-purple-50/70 dark:from-blue-950/30 dark:via-indigo-950/25 dark:to-purple-950/30 border border-indigo-200/80 dark:border-indigo-800/50 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <div className="p-3 rounded-2xl bg-gradient-to-tr from-blue-600 via-indigo-600 to-purple-600 text-white shadow-lg shadow-indigo-500/25 shrink-0">
              <CloudUpload className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white tracking-tight">
                Multi-Server BBB Migration & Cloudflare R2 Analytics
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Link external BigBlueButton servers, filter by client or course, and transfer recordings zero-egress to Cloudflare R2.
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 border border-emerald-300 dark:border-emerald-800 px-3 py-1 text-xs font-bold text-emerald-700 dark:text-emerald-300">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            Zero-Egress R2 Ready
          </span>
        </div>
      </div>

      {/* 1. R2 Storage Analytics Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="glass-card rounded-2xl border border-blue-200/80 dark:border-blue-900/50 bg-gradient-to-br from-blue-50/80 via-white to-indigo-50/40 dark:from-blue-950/30 dark:via-slate-900 dark:to-indigo-950/20 p-5 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-blue-800 dark:text-blue-300">
            <span>Total Cloudflare R2 Storage</span>
            <div className="p-2 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-500/25">
              <HardDrive className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 text-3xl font-black text-slate-900 dark:text-white">
            {formatBytes(totalR2Bytes)}
          </div>
          <p className="mt-1.5 text-xs font-medium text-blue-700/80 dark:text-blue-300/80">
            {totalR2Recordings} total archived recordings across all colleges
          </p>
        </div>

        <div className="glass-card rounded-2xl border border-emerald-200/80 dark:border-emerald-900/50 bg-gradient-to-br from-emerald-50/80 via-white to-teal-50/40 dark:from-emerald-950/30 dark:via-slate-900 dark:to-teal-950/20 p-5 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
            <span>Linked Old BBB Servers</span>
            <div className="p-2 rounded-xl bg-gradient-to-tr from-emerald-500 to-teal-600 text-white shadow-md shadow-emerald-500/25">
              <Server className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 text-3xl font-black text-slate-900 dark:text-white">
            {sources.length}
          </div>
          <p className="mt-1.5 text-xs font-medium text-emerald-700/80 dark:text-emerald-300/80">
            Multi-server API pool ready for parallel migration
          </p>
        </div>

        <div className="glass-card rounded-2xl border border-amber-200/80 dark:border-amber-900/50 bg-gradient-to-br from-amber-50/80 via-white to-orange-50/40 dark:from-amber-950/30 dark:via-slate-900 dark:to-orange-950/20 p-5 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
            <span>Active Transfer Jobs</span>
            <div className="p-2 rounded-xl bg-gradient-to-tr from-amber-500 to-orange-600 text-white shadow-md shadow-amber-500/25">
              <CloudUpload className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 text-3xl font-black text-slate-900 dark:text-white">
            {jobs.filter((j) => j.status === "RUNNING" || j.status === "PENDING").length}
          </div>
          <p className="mt-1.5 text-xs font-medium text-amber-700/80 dark:text-amber-300/80">
            {jobs.filter((j) => j.status === "COMPLETED").length} completed jobs
          </p>
        </div>
      </div>

      {/* Per-College R2 Breakdown */}
      <div className="glass-card rounded-2xl border border-purple-200/70 dark:border-purple-900/40 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm">
        <div className="flex items-center justify-between mb-3.5">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <span className="p-1.5 rounded-lg bg-gradient-to-tr from-purple-600 to-indigo-600 text-white shadow-xs">
              <Database className="w-3.5 h-3.5" />
            </span>
            Per-College R2 Storage Usage
          </h3>
          <button
            onClick={loadJobsAndAnalytics}
            className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40"
          >
            <RefreshCw className="w-3 h-3" /> Refresh
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {perCollegeStorage.map((c) => {
            const pct = c.limitBytes > 0 ? Math.min(100, (c.totalBytes / c.limitBytes) * 100) : 0;
            return (
              <div
                key={c.collegeId}
                className="rounded-xl border border-indigo-100 dark:border-indigo-900/50 bg-gradient-to-br from-indigo-50/50 via-white to-purple-50/40 dark:from-indigo-950/20 dark:to-slate-950/60 p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                    {c.collegeName}
                  </span>
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 shrink-0">
                    {c.recordingCount} vids
                  </span>
                </div>
                <div className="mt-1.5 text-base font-black bg-gradient-to-r from-indigo-600 to-purple-600 bg-clip-text text-transparent">
                  {formatBytes(c.totalBytes)}
                </div>
                <div className="mt-2 h-2 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-blue-500 via-indigo-500 to-purple-500 rounded-full"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] font-medium text-slate-500">
                  <span>
                    Limit: {formatBytes(c.limitBytes)} ({pct.toFixed(1)}%)
                  </span>
                </div>
                <div className="mt-2 pt-2 border-t border-indigo-100/80 dark:border-indigo-900/40 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold text-slate-500">Retention:</span>
                  <select
                    value={c.recordingRetentionDays ?? 90}
                    onChange={(e) => handleRetentionChange(c.collegeId, Number(e.target.value))}
                    className="rounded-lg border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 px-2 py-0.5 text-[10px] font-bold text-indigo-700 dark:text-indigo-300"
                  >
                    <option value={30}>30 Days</option>
                    <option value={60}>60 Days</option>
                    <option value={90}>90 Days</option>
                    <option value={180}>180 Days</option>
                    <option value={365}>365 Days</option>
                    <option value={0}>Unlimited</option>
                  </select>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. Multi-Server BBB Source Manager */}
      <div className="glass-card rounded-2xl border border-emerald-200/70 dark:border-emerald-900/40 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <span className="p-1.5 rounded-lg bg-gradient-to-tr from-emerald-500 to-teal-600 text-white shadow-xs">
              <Link2 className="w-4 h-4" />
            </span>
            External BigBlueButton Servers (Multi-Server Migration Pool)
          </h3>
          <button
            onClick={handleScanServers}
            disabled={selectedSourceIds.length === 0 || isScanning}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-2 text-xs font-bold text-white shadow-md shadow-indigo-500/25 hover:from-blue-700 hover:to-indigo-700 disabled:opacity-50"
          >
            {isScanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Scan Selected Servers ({selectedSourceIds.length})
          </button>
        </div>

        <form onSubmit={handleAddSource} className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <input
            type="text"
            placeholder="Server Label (e.g. Old LB Server)"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            required
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 px-3 py-2 text-xs focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 outline-none"
          />
          <input
            type="url"
            placeholder="https://lb.oldserver.com/bigbluebutton/api/"
            value={newUrl}
            onChange={(e) => setNewUrl(e.target.value)}
            required
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 px-3 py-2 text-xs focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 outline-none"
          />
          <input
            type="text"
            placeholder="BBB Shared Secret"
            value={newSecret}
            onChange={(e) => setNewSecret(e.target.value)}
            required
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 px-3 py-2 text-xs focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 outline-none"
          />
          <button
            type="submit"
            disabled={isAddingSource}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-3 py-2 text-xs font-bold text-white shadow-md shadow-emerald-500/25 hover:from-emerald-600 hover:to-teal-700 disabled:opacity-50"
          >
            {isAddingSource ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            Link & Verify Server
          </button>
        </form>

        {sourceError && (
          <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            {sourceError}
          </div>
        )}

        {sources.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {sources.map((src) => {
              const checked = selectedSourceIds.includes(src.id);
              return (
                <div
                  key={src.id}
                  onClick={() =>
                    setSelectedSourceIds((prev) =>
                      checked ? prev.filter((id) => id !== src.id) : [...prev, src.id]
                    )
                  }
                  className={`cursor-pointer rounded-xl border p-3.5 transition-all ${
                    checked
                      ? "border-indigo-500 bg-gradient-to-br from-indigo-50 to-blue-50/70 dark:from-indigo-950/40 dark:to-blue-950/30 shadow-sm ring-2 ring-indigo-500/20"
                      : "border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 hover:border-indigo-300"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <input type="checkbox" checked={checked} readOnly className="rounded accent-indigo-600" />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {src.name}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">{src.bbbUrl}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteSource(src.id);
                      }}
                      className="text-slate-400 hover:text-red-500 p-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="mt-2.5 flex items-center justify-between text-[11px]">
                    <span className="font-bold text-indigo-600 dark:text-indigo-400">
                      {src.totalRecordings} recordings
                    </span>
                    <span className="rounded-full bg-emerald-100 dark:bg-emerald-950/70 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                      {src.status}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. Scanned Recordings & Target College Mapping */}
      {scanResults.length > 0 && (
        <div className="min-w-0 w-full overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Scanned Recordings ({filteredRecordings.length} / {allScannedRecordings.length})
              </h3>
              <p className="text-xs text-slate-500">
                Filter by client origin or course, then assign to any target College Account.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <select
                value={targetCollegeId}
                onChange={(e) => setTargetCollegeId(e.target.value)}
                className="w-full sm:w-auto rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-medium"
              >
                {colleges.map((c) => (
                  <option key={c.id} value={c.id}>
                    Target: {c.name} ({c.slug})
                  </option>
                ))}
              </select>

              <button
                onClick={handleStartMigration}
                disabled={selectedRecordIds.size === 0 || !targetCollegeId || isStartingJob}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {isStartingJob ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="w-3.5 h-3.5" />
                )}
                Transfer Selected ({selectedRecordIds.size}) to R2
              </button>
            </div>
          </div>

          {/* Filters */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <select
              value={originFilter}
              onChange={(e) => {
                setOriginFilter(e.target.value);
                setCourseFilter("ALL");
              }}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="ALL">All Client Origins ({allScannedRecordings.length})</option>
              {uniqueOrigins.map(([org, count]) => (
                <option key={org} value={org}>
                  {org} ({count})
                </option>
              ))}
            </select>

            <select
              value={courseFilter}
              onChange={(e) => setCourseFilter(e.target.value)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="ALL">All Courses ({uniqueCourses.length})</option>
              {uniqueCourses.map(([course, count]) => (
                <option key={course} value={course}>
                  {course} ({count})
                </option>
              ))}
            </select>

            <div className="relative md:col-span-2">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Search title, course, or recordID..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-8 pr-3 py-2 text-xs"
              />
            </div>
          </div>

          {/* Recordings Table */}
          <div className="w-full max-w-full max-h-96 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="p-2.5">
                    <input
                      type="checkbox"
                      onChange={toggleSelectAllFiltered}
                      checked={
                        filteredRecordings.some((r) => !r.alreadyImported) &&
                        filteredRecordings
                          .filter((r) => !r.alreadyImported)
                          .every((r) => selectedRecordIds.has(r.recordId))
                      }
                    />
                  </th>
                  <th className="p-2.5">Title</th>
                  <th className="p-2.5">Course</th>
                  <th className="p-2.5">Origin</th>
                  <th className="p-2.5">Date</th>
                  <th className="p-2.5">Duration</th>
                  <th className="p-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredRecordings.slice(0, 200).map((rec) => {
                  const checked = selectedRecordIds.has(rec.recordId);
                  return (
                    <tr key={rec.recordId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="p-2.5">
                        <input
                          type="checkbox"
                          disabled={rec.alreadyImported}
                          checked={checked}
                          onChange={() => {
                            const next = new Set(selectedRecordIds);
                            if (checked) next.delete(rec.recordId);
                            else next.add(rec.recordId);
                            setSelectedRecordIds(next);
                          }}
                        />
                      </td>
                      <td className="p-2.5 font-medium text-slate-900 dark:text-slate-100 max-w-xs truncate">
                        {rec.title}
                      </td>
                      <td className="p-2.5 text-slate-600 dark:text-slate-400 max-w-[180px] truncate">
                        {rec.courseName}
                      </td>
                      <td className="p-2.5 text-slate-500">{rec.originServer}</td>
                      <td className="p-2.5 text-slate-500 whitespace-nowrap">
                        {rec.startTimeMs ? new Date(rec.startTimeMs).toLocaleDateString() : "-"}
                      </td>
                      <td className="p-2.5 whitespace-nowrap">
                        {Math.round(rec.durationSeconds / 60)} min
                      </td>
                      <td className="p-2.5">
                        {rec.alreadyImported ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 dark:bg-emerald-950/60 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 className="w-3 h-3" /> In R2
                          </span>
                        ) : (
                          <span className="inline-flex rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] text-slate-600 dark:text-slate-300">
                            Ready
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 4. Live Transfer Progress Monitor */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm space-y-4">
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">
          Live Transfer Progress & Customer Mapping
        </h3>

        {jobs.length === 0 ? (
          <p className="text-xs text-slate-500">No migration jobs started yet.</p>
        ) : (
          <div className="space-y-4">
            {jobs.map((job) => {
              const processed = job.completedCount + job.failedCount;
              const pct = job.totalCount > 0 ? Math.round((processed / job.totalCount) * 100) : 0;
              const pending = Math.max(0, job.totalCount - processed);
              return (
                <div
                  key={job.id}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-white">
                          {job.source.name} → {job.college.name}
                        </span>
                        <span className="rounded-full bg-indigo-100 dark:bg-indigo-950/60 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                          {job.college.slug}
                        </span>
                        <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-medium">
                          {job.status}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        Transferred: <strong>{job.completedCount}</strong> | Pending:{" "}
                        <strong>{pending}</strong> | Failed: <strong>{job.failedCount}</strong> |{" "}
                        Data: <strong>{formatBytes(job.transferredBytes)}</strong>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {job.status === "RUNNING" && (
                        <button
                          onClick={() => handleJobAction(job.id, "pause")}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Pause className="w-3 h-3" /> Pause
                        </button>
                      )}
                      {job.status === "PAUSED" && (
                        <button
                          onClick={() => handleJobAction(job.id, "resume")}
                          className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-xs text-white hover:bg-indigo-700"
                        >
                          <Play className="w-3 h-3" /> Resume
                        </button>
                      )}
                      {job.failedCount > 0 && (
                        <button
                          onClick={() => handleJobAction(job.id, "retry-failed")}
                          className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2.5 py-1 text-xs text-white hover:bg-amber-700"
                        >
                          <RotateCcw className="w-3 h-3" /> Retry Failed
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Progress bar */}
                  <div className="space-y-1">
                    <div className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full transition-all duration-300 ${
                          job.status === "FAILED" ? "bg-red-500" : "bg-emerald-500"
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-[11px] text-slate-500">
                      <span>
                        {processed} / {job.totalCount} videos
                      </span>
                      <span>{pct}%</span>
                    </div>
                  </div>

                  {/* Recent video statuses */}
                  {job.items.length > 0 && (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1">
                      {job.items.slice(0, 6).map((item) => (
                        <div
                          key={item.id}
                          className="flex items-center justify-between rounded bg-slate-50 dark:bg-slate-950/60 px-2.5 py-1.5 text-[11px]"
                        >
                          <span className="truncate mr-2 text-slate-700 dark:text-slate-300">
                            {item.title}
                          </span>
                          <span className="shrink-0 font-semibold flex items-center gap-1">
                            {item.status === "COMPLETED" && (
                              <CheckCircle2 className="w-3 h-3 text-emerald-500" />
                            )}
                            {item.status === "FAILED" && (
                              <AlertCircle className="w-3 h-3 text-red-500" />
                            )}
                            {(item.status === "DOWNLOADING" || item.status === "UPLOADING") && (
                              <Loader2 className="w-3 h-3 animate-spin text-indigo-500" />
                            )}
                            {item.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 5. Archived R2 Recordings Library (Thumbnails + Keep / Delete) */}
      <div className="glass-card rounded-2xl border border-indigo-200/70 dark:border-indigo-900/40 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="p-1.5 rounded-lg bg-gradient-to-tr from-blue-600 to-purple-600 text-white shadow-xs">
                <Play className="w-4 h-4" />
              </span>
              R2 Recordings Library & Thumbnails ({libraryTotalCount})
            </h3>
            <p className="text-xs text-slate-500">
              Preview video thumbnails, filter by date/size/course, or delete unwanted videos to free R2 storage.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Grid / List View Switcher */}
            <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-950 p-0.5">
              <button
                type="button"
                onClick={() => setLibraryViewMode("grid")}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                  libraryViewMode === "grid"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                }`}
                title="Thumbnails Grid View"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>Grid</span>
              </button>
              <button
                type="button"
                onClick={() => setLibraryViewMode("list")}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                  libraryViewMode === "list"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                }`}
                title="Compact List View"
              >
                <List className="w-3.5 h-3.5" />
                <span>List</span>
              </button>
            </div>

            {libraryViewMode === "grid" && (
              <select
                value={libraryColumns}
                onChange={(e) => setLibraryColumns(Number(e.target.value) as 2 | 3 | 4 | 5)}
                className="rounded-xl border border-purple-200 dark:border-purple-800 bg-purple-50/70 dark:bg-purple-950/40 px-2.5 py-1.5 text-xs font-bold text-purple-700 dark:text-purple-300"
                title="Thumbnails per row"
              >
                <option value={2}>2 / row</option>
                <option value={3}>3 / row</option>
                <option value={4}>4 / row</option>
                <option value={5}>5 / row</option>
              </select>
            )}

            <select
              value={libraryPerPage}
              onChange={(e) => {
                setLibraryPerPage(Number(e.target.value));
                setLibraryPage(1);
              }}
              className="rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/40 px-2.5 py-1.5 text-xs font-bold text-indigo-700 dark:text-indigo-300"
              title="Thumbnails per page"
            >
              <option value={6}>6 / page</option>
              <option value={12}>12 / page</option>
              <option value={24}>24 / page</option>
              <option value={48}>48 / page</option>
              <option value={96}>96 / page</option>
            </select>
            {archivedRecordings.length > 0 && (
              <label className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                <input
                  type="checkbox"
                  checked={
                    archivedRecordings.length > 0 &&
                    archivedRecordings.every((r) => selectedArchiveIds.has(r.id))
                  }
                  onChange={() => {
                    const allSelected = archivedRecordings.every((r) =>
                      selectedArchiveIds.has(r.id)
                    );
                    const next = new Set(selectedArchiveIds);
                    if (allSelected) {
                      archivedRecordings.forEach((r) => next.delete(r.id));
                    } else {
                      archivedRecordings.forEach((r) => next.add(r.id));
                    }
                    setSelectedArchiveIds(next);
                  }}
                  className="rounded accent-rose-600 cursor-pointer"
                />
                <span>Select All</span>
              </label>
            )}
            <button
              onClick={handlePruneExpired}
              disabled={isDeletingArchive}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3 py-1.5 text-xs font-bold text-amber-700 dark:text-amber-300 hover:bg-amber-100 disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Prune Expired
            </button>
            {selectedArchiveIds.size > 0 && (
              <button
                onClick={() => handleDeleteArchived(Array.from(selectedArchiveIds))}
                disabled={isDeletingArchive}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" /> Delete Selected ({selectedArchiveIds.size})
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <select
              value={libraryCollegeFilter}
              onChange={(e) => {
                setLibraryCollegeFilter(e.target.value);
                setLibraryPage(1);
              }}
              className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 px-3 py-2 text-xs font-medium focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 outline-none"
            >
              <option value="ALL">All Colleges</option>
              {colleges.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <select
              value={librarySizeFilter}
              onChange={(e) => {
                setLibrarySizeFilter(e.target.value);
                setLibraryPage(1);
              }}
              className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 px-3 py-2 text-xs font-medium focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 outline-none"
            >
              <option value="ALL">All Sizes</option>
              <option value="UNDER_50">&lt; 50 MB</option>
              <option value="OVER_50">&ge; 50 MB</option>
              <option value="OVER_150">&ge; 150 MB</option>
            </select>

            <select
              value={librarySort}
              onChange={(e) => {
                setLibrarySort(e.target.value);
                setLibraryPage(1);
              }}
              className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 px-3 py-2 text-xs font-medium focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 outline-none"
            >
              <option value="newest">Newest First</option>
              <option value="oldest">Oldest First</option>
              <option value="largest">Largest Size</option>
              <option value="smallest">Smallest Size</option>
              <option value="longest">Longest Duration</option>
            </select>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Search title / course..."
                value={librarySearch}
                onChange={(e) => {
                  setLibrarySearch(e.target.value);
                  setLibraryPage(1);
                }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 pl-8 pr-3 py-2 text-xs focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 outline-none"
              />
            </div>
          </div>

          {/* Polished Date Range Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-indigo-100 dark:border-indigo-900/40 bg-indigo-50/40 dark:bg-indigo-950/20 px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300">Date Range:</span>
              <div
                onClick={() => openDatePicker(dateFromRef)}
                className="cursor-pointer flex items-center gap-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 px-2.5 py-1 hover:border-indigo-400 transition"
              >
                <Calendar className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                <span className="text-[10px] font-semibold text-slate-400 uppercase">From</span>
                <input
                  ref={dateFromRef}
                  type="date"
                  value={libraryDateFrom}
                  onClick={(e) => {
                    e.stopPropagation();
                    openDatePicker(dateFromRef);
                  }}
                  onChange={(e) => {
                    setLibraryDateFrom(e.target.value);
                    setLibraryPage(1);
                  }}
                  className="cursor-pointer bg-transparent text-xs font-medium text-slate-700 dark:text-slate-200 outline-none"
                />
              </div>
              <span className="text-xs text-slate-400">→</span>
              <div
                onClick={() => openDatePicker(dateToRef)}
                className="cursor-pointer flex items-center gap-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 px-2.5 py-1 hover:border-indigo-400 transition"
              >
                <Calendar className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                <span className="text-[10px] font-semibold text-slate-400 uppercase">To</span>
                <input
                  ref={dateToRef}
                  type="date"
                  value={libraryDateTo}
                  onClick={(e) => {
                    e.stopPropagation();
                    openDatePicker(dateToRef);
                  }}
                  onChange={(e) => {
                    setLibraryDateTo(e.target.value);
                    setLibraryPage(1);
                  }}
                  className="cursor-pointer bg-transparent text-xs font-medium text-slate-700 dark:text-slate-200 outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { label: "Today", days: 0 },
                { label: "Last 7 Days", days: 7 },
                { label: "Last 30 Days", days: 30 },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    const end = new Date();
                    const start = new Date();
                    start.setDate(end.getDate() - preset.days);
                    setLibraryDateFrom(start.toISOString().slice(0, 10));
                    setLibraryDateTo(end.toISOString().slice(0, 10));
                    setLibraryPage(1);
                  }}
                  className="rounded-lg border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/40"
                >
                  {preset.label}
                </button>
              ))}
              {(libraryDateFrom || libraryDateTo) && (
                <button
                  type="button"
                  onClick={() => {
                    setLibraryDateFrom("");
                    setLibraryDateTo("");
                    setLibraryPage(1);
                  }}
                  className="rounded-lg bg-slate-200 dark:bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-300"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </div>

        {archivedRecordings.length === 0 ? (
          <p className="text-xs text-slate-500">No archived R2 recordings found for this filter.</p>
        ) : libraryViewMode === "list" ? (
          <div className="w-full max-w-full overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full min-w-[700px] text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="p-2.5 w-8">
                    <input
                      type="checkbox"
                      checked={
                        archivedRecordings.length > 0 &&
                        archivedRecordings.every((r) => selectedArchiveIds.has(r.id))
                      }
                      onChange={() => {
                        const allSelected = archivedRecordings.every((r) =>
                          selectedArchiveIds.has(r.id)
                        );
                        const next = new Set(selectedArchiveIds);
                        if (allSelected) {
                          archivedRecordings.forEach((r) => next.delete(r.id));
                        } else {
                          archivedRecordings.forEach((r) => next.add(r.id));
                        }
                        setSelectedArchiveIds(next);
                      }}
                      className="rounded accent-rose-600 cursor-pointer"
                      title="Select All"
                    />
                  </th>
                  <th className="p-2.5">Preview</th>
                  <th className="p-2.5">Title & Course</th>
                  <th className="p-2.5">College</th>
                  <th className="p-2.5">Date / Expiry</th>
                  <th className="p-2.5">Size / Duration</th>
                  <th className="p-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {archivedRecordings.map((rec) => {
                  const checked = selectedArchiveIds.has(rec.id);
                  return (
                    <tr key={rec.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="p-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            const next = new Set(selectedArchiveIds);
                            if (checked) next.delete(rec.id);
                            else next.add(rec.id);
                            setSelectedArchiveIds(next);
                          }}
                          className="rounded accent-rose-600 cursor-pointer"
                        />
                      </td>
                      <td className="p-2.5">
                        <button
                          type="button"
                          onClick={() => rec.streamUrl && setPlayingRecording(rec)}
                          className="relative w-20 h-12 rounded-lg overflow-hidden bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 flex items-center justify-center group"
                          title={rec.streamUrl ? "Play Recording" : "No stream available"}
                        >
                          <Play className="w-4 h-4 text-indigo-300 group-hover:text-white group-hover:scale-110 transition" />
                        </button>
                      </td>
                      <td className="p-2.5 max-w-xs">
                        <div className="font-bold text-slate-900 dark:text-white truncate">{rec.title}</div>
                        <div className="text-[11px] text-indigo-600 dark:text-indigo-400 truncate">{rec.courseName}</div>
                      </td>
                      <td className="p-2.5 text-slate-700 dark:text-slate-300 font-medium">{rec.college.name}</td>
                      <td className="p-2.5 text-slate-500 whitespace-nowrap">
                        <div>{rec.publishedAt ? new Date(rec.publishedAt).toLocaleDateString() : "-"}</div>
                        <div className="text-[10px]">
                          {rec.expiresAt ? `Exp: ${new Date(rec.expiresAt).toLocaleDateString()}` : "No Expiry"}
                        </div>
                      </td>
                      <td className="p-2.5 whitespace-nowrap">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">{formatBytes(rec.sizeBytes)}</span>
                        <div className="text-[10px] text-slate-500">{Math.round(rec.durationSeconds / 60)} min</div>
                      </td>
                      <td className="p-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {rec.streamUrl && (
                            <>
                              <button
                                type="button"
                                onClick={() => setPlayingRecording(rec)}
                                className="p-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-100"
                                title="Play Recording"
                              >
                                <Play className="w-3.5 h-3.5" />
                              </button>
                              <a
                                href={rec.streamUrl}
                                download={`${rec.bbbRecordId}.mp4`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="p-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-100"
                                title="Download MP4"
                              >
                                <Download className="w-3.5 h-3.5" />
                              </a>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteArchived([rec.id])}
                            disabled={isDeletingArchive}
                            className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                            title="Delete from R2 & Database"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div
            className={`grid grid-cols-1 sm:grid-cols-2 gap-4 ${
              libraryColumns === 2
                ? "lg:grid-cols-2"
                : libraryColumns === 4
                  ? "lg:grid-cols-4"
                  : libraryColumns === 5
                    ? "lg:grid-cols-5"
                    : "lg:grid-cols-3"
            }`}
          >
            {archivedRecordings.map((rec) => {
              const checked = selectedArchiveIds.has(rec.id);
              return (
                <div
                  key={rec.id}
                  className={`rounded-xl border overflow-hidden transition ${
                    checked
                      ? "border-rose-400 ring-2 ring-rose-500/20"
                      : "border-slate-200 dark:border-slate-800"
                  } bg-slate-50/50 dark:bg-slate-950/50 flex flex-col`}
                >
                  {/* Instant Video Poster Card (zero-lag, no connection starvation) */}
                  <div className="relative bg-gradient-to-br from-slate-900 via-indigo-950/90 to-slate-900 h-36 flex flex-col items-center justify-center p-3 group overflow-hidden">
                    <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(99,102,241,0.28),transparent_60%)]" />
                    <span className="relative z-10 mb-6 px-2.5 py-0.5 rounded-full bg-white/10 border border-white/15 text-[10px] font-semibold text-indigo-200 max-w-[85%] truncate">
                      {rec.courseName}
                    </span>
                    {rec.streamUrl ? (
                      <button
                        type="button"
                        onClick={() => setPlayingRecording(rec)}
                        className="absolute inset-0 z-20 flex items-center justify-center bg-black/15 group-hover:bg-black/35 transition"
                        title="Play Recording"
                      >
                        <span className="p-3.5 rounded-full bg-gradient-to-tr from-blue-600 to-indigo-600 text-white shadow-xl shadow-indigo-500/40 group-hover:scale-110 transition">
                          <Play className="w-4 h-4" />
                        </span>
                      </button>
                    ) : (
                      <HardDrive className="w-8 h-8 text-slate-600" />
                    )}
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        const next = new Set(selectedArchiveIds);
                        if (checked) next.delete(rec.id);
                        else next.add(rec.id);
                        setSelectedArchiveIds(next);
                      }}
                      className="relative z-30 self-start mt-auto mb-auto absolute top-2.5 left-2.5 rounded accent-rose-600 w-4 h-4 cursor-pointer"
                    />
                    <span className="relative z-10 mt-auto self-end rounded-md bg-black/70 px-2 py-0.5 text-[10px] font-bold text-white">
                      {Math.round(rec.durationSeconds / 60)} min • {formatBytes(rec.sizeBytes)}
                    </span>
                  </div>

                  {/* Metadata & Delete */}
                  <div className="p-3 space-y-1.5 flex-1 flex flex-col justify-between">
                    <div>
                      <div className="text-xs font-bold text-slate-900 dark:text-white line-clamp-1">
                        {rec.title}
                      </div>
                      <div className="text-[11px] text-indigo-600 dark:text-indigo-400 font-medium truncate">
                        {rec.courseName}
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-slate-200/70 dark:border-slate-800 text-[10px] text-slate-500">
                      <div>
                        <span className="font-semibold text-slate-700 dark:text-slate-300">
                          {rec.college.name}
                        </span>
                        <div>
                          {rec.publishedAt ? new Date(rec.publishedAt).toLocaleDateString() : "-"} •{" "}
                          {rec.expiresAt
                            ? `Exp: ${new Date(rec.expiresAt).toLocaleDateString()}`
                            : "No Expiry"}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {rec.streamUrl && (
                          <a
                            href={rec.streamUrl}
                            download={`${rec.bbbRecordId}.mp4`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-1.5 rounded-lg text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                            title="Download MP4"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteArchived([rec.id])}
                          disabled={isDeletingArchive}
                          className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                          title="Delete from R2 & Database"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Pagination Bar */}
        {libraryTotalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
            <span className="text-slate-500">
              Page <strong>{libraryPage}</strong> of <strong>{libraryTotalPages}</strong> ({libraryTotalCount} total)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={libraryPage <= 1}
                onClick={() => setLibraryPage((p) => Math.max(1, p - 1))}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1 font-semibold disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={libraryPage >= libraryTotalPages}
                onClick={() => setLibraryPage((p) => Math.min(libraryTotalPages, p + 1))}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1 font-semibold disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Inline R2 Video Player Modal */}
      {playingRecording && playingRecording.streamUrl && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPlayingRecording(null)}
        >
          <div
            className="w-full max-w-3xl rounded-2xl bg-slate-950 border border-slate-800 overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 text-white gap-3">
              <div className="min-w-0">
                <div className="text-sm font-bold truncate">{playingRecording.title}</div>
                <div className="text-xs text-slate-400 truncate">
                  {playingRecording.courseName} • {playingRecording.college.name}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={playingRecording.streamUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-xs font-bold"
                >
                  Open MP4
                </a>
                <button
                  onClick={() => setPlayingRecording(null)}
                  className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold"
                >
                  Close
                </button>
              </div>
            </div>
            <video
              key={playingRecording.id}
              src={playingRecording.streamUrl}
              controls
              autoPlay
              playsInline
              preload="auto"
              className="w-full max-h-[70vh] bg-black"
            />
          </div>
        </div>
      )}
    </div>
  );
}
