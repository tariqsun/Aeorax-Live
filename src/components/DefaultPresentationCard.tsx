"use client";

import React, { useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, FileText, Loader2, Upload } from "lucide-react";

interface NodeDeployResult {
  fqdn: string;
  ok: boolean;
  message: string;
}

export default function DefaultPresentationCard() {
  const [configured, setConfigured] = useState(false);
  const [filename, setFilename] = useState<string>("");
  const [previewUrl, setPreviewUrl] = useState<string>("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [nodeResults, setNodeResults] = useState<NodeDeployResult[]>([]);

  const loadCurrent = async () => {
    try {
      const res = await fetch("/api/nodes/branding/presentation", { cache: "no-store" });
      const data = await res.json();
      if (data.success && data.configured) {
        setConfigured(true);
        setFilename(data.filename || "default.pdf");
        setPreviewUrl(data.previewUrl || "");
      }
    } catch {
      // ignore initial fetch error
    }
  };

  useEffect(() => {
    loadCurrent();
  }, []);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) return;
    setIsUploading(true);
    setStatusMsg(null);
    setErrorMsg(null);
    setNodeResults([]);

    try {
      const fd = new FormData();
      fd.append("file", selectedFile);
      const res = await fetch("/api/nodes/branding/presentation", {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!data.success) {
        setErrorMsg(data.error || "Upload failed");
      } else {
        setConfigured(true);
        setFilename(data.filename || selectedFile.name);
        setPreviewUrl(data.previewUrl || "");
        setNodeResults(data.nodeResults || []);
        setStatusMsg(data.message || "Default presentation updated.");
        setSelectedFile(null);
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Network error");
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <div className="glass-card p-5 rounded-2xl border border-indigo-200/80 dark:border-indigo-900/50 bg-gradient-to-br from-indigo-50/40 via-white to-purple-50/30 dark:from-indigo-950/20 dark:via-slate-900 dark:to-purple-950/20 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-gradient-to-tr from-indigo-600 to-purple-600 text-white shadow-md shadow-indigo-500/20">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-sm font-extrabold text-slate-900 dark:text-white">
              Default Whiteboard Presentation (PDF)
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Automatically applied to all Single-Node & Load-Balancer (Scalelite) classrooms.
            </p>
          </div>
        </div>

        {configured && previewUrl && (
          <a
            href={previewUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Preview Current ({filename})
          </a>
        )}
      </div>

      <form onSubmit={handleUpload} className="flex flex-wrap items-center gap-3">
        <input
          type="file"
          accept=".pdf,application/pdf"
          onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
          className="flex-1 min-w-[220px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-3 file:py-1 file:text-xs file:font-bold file:text-indigo-700"
        />
        <button
          type="submit"
          disabled={!selectedFile || isUploading}
          className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 px-4 py-2 text-xs font-bold text-white shadow-md shadow-indigo-500/25 hover:from-indigo-700 hover:to-purple-700 disabled:opacity-50"
        >
          {isUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
          Upload & Deploy to All Nodes
        </button>
      </form>

      {statusMsg && (
        <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3 py-2 text-xs text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      )}

      {nodeResults.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {nodeResults.map((nr) => (
            <div
              key={nr.fqdn}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white/70 dark:bg-slate-950/60 px-3 py-2 text-[11px] flex items-center justify-between gap-2"
            >
              <span className="font-bold text-slate-800 dark:text-slate-200 truncate">{nr.fqdn}</span>
              <span className={nr.ok ? "text-emerald-600 font-semibold" : "text-amber-600"}>
                {nr.ok ? "Synced" : "R2 Fallback"}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
