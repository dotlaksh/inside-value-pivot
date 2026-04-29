"use client";

import React, { useState, useCallback, useRef, useEffect } from "react";
import {
  ChevronUp, ChevronDown, ChevronLeft, ChevronRight,
  Menu, X, TrendingUp, TrendingDown, Minus, AlertCircle,
} from "lucide-react";
import { calculateFloorPivots, isInsideMonth, findBuyPoint, findStopLoss } from "@/lib/pivots";
import { getScanMode, currentMonthLabel, nextMonthLabel } from "@/lib/yahoo";
import ChartModal, { type ScanResult } from "@/components/ChartModal";

// ─── Config ───────────────────────────────────────────────────────────────────

type IndexKey = "all" | "largecaps" | "midcaps" | "smallcaps" | "microcaps";

const INDICES: Record<IndexKey, { label: string; sub: string; file: string }> = {
  all:       { label: "F&O",        sub: "Nifty F&O",          file: "/stocks.json"    },
  largecaps: { label: "Largecaps",      sub: "Nifty 100",          file: "/largecaps.json" },
  midcaps:   { label: "Midcaps",        sub: "Midcap 150",         file: "/midcaps.json"   },
  smallcaps: { label: "Smallcaps",      sub: "Smallcap 250",       file: "/smallcaps.json" },
  microcaps: { label: "Microcaps",      sub: "Microcap 250",       file: "/microcaps.json" },
};
const INDEX_KEYS: IndexKey[] = ["all", "largecaps", "midcaps", "smallcaps", "microcaps"];

type StockEntry = { Symbol: string; Name: string };
type SortKey    = "symbol" | "cmp" | "buyPoint" | "stopLoss" | "riskPct" | "ppTrend";
type SortDir    = "asc" | "desc";

const BATCH   = 10;
const PER_PAGE = 15;

function n2(v: number | null | undefined, d = 2) {
  return v == null || !isFinite(v) ? "—" : v.toFixed(d);
}
function risk(bp: number | null, sl: number | null) {
  return bp && sl ? (Math.abs(bp - sl) / bp) * 100 : null;
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function ScannerPage() {
  const [idx,        setIdx]        = useState<IndexKey>("all");
  const [stocks,     setStocks]     = useState<StockEntry[]>([]);
  const [idxLoading, setIdxLoading] = useState(false);
  const [idxError,   setIdxError]   = useState<string | null>(null);

  const [scanning,   setScanning]   = useState(false);
  const [results,    setResults]    = useState<ScanResult[]>([]);
  const [done,       setDone]       = useState(0);
  const [errs,       setErrs]       = useState(0);
  const abort = useRef(false);

  const [mode, setMode] = useState<"current_month" | "next_month">(getScanMode);
  const monthLabel = mode === "current_month" ? currentMonthLabel() : nextMonthLabel();

  const [sortKey, setSortKey] = useState<SortKey>("symbol");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [page,    setPage]    = useState(1);
  const [modal,   setModal]   = useState<number | null>(null);
  const [drawer,  setDrawer]  = useState(false);

  // ── Load index file ────────────────────────────────────────────────────────
  useEffect(() => {
    setIdxLoading(true); setIdxError(null);
    setStocks([]); setResults([]); setDone(0); setErrs(0); setPage(1);
    fetch(INDICES[idx].file)
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((d: StockEntry[]) => {
        if (!Array.isArray(d) || !d.length) throw new Error("Empty or invalid JSON");
        setStocks(d);
      })
      .catch(e => setIdxError(e.message))
      .finally(() => setIdxLoading(false));
  }, [idx]);

  // ── Sort ───────────────────────────────────────────────────────────────────
  const sort = (k: SortKey) => {
    if (k === sortKey) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortKey(k); setSortDir("asc"); }
    setPage(1);
  };

  const sorted = [...results].sort((a, b) => {
    let av: any, bv: any;
    if (sortKey === "symbol")   { av = a.symbol;           bv = b.symbol; }
    if (sortKey === "cmp")      { av = a.cmp;              bv = b.cmp; }
    if (sortKey === "buyPoint") { av = a.buyPoint  ?? 0;   bv = b.buyPoint  ?? 0; }
    if (sortKey === "stopLoss") { av = a.stopLoss  ?? 0;   bv = b.stopLoss  ?? 0; }
    if (sortKey === "riskPct")  { av = risk(a.buyPoint, a.stopLoss) ?? 0; bv = risk(b.buyPoint, b.stopLoss) ?? 0; }
    if (sortKey === "ppTrend")  { av = a.ppTrend;          bv = b.ppTrend; }
    if (typeof av === "string") return sortDir === "asc" ? av.localeCompare(bv) : bv.localeCompare(av);
    return sortDir === "asc" ? av - bv : bv - av;
  });

  const pages    = Math.ceil(sorted.length / PER_PAGE);
  const pageRows = sorted.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  const pct      = stocks.length ? (done / stocks.length) * 100 : 0;

  // ── Scan ───────────────────────────────────────────────────────────────────
  const runScan = useCallback(async () => {
    if (scanning || !stocks.length) return;
    abort.current = false;
    setScanning(true); setResults([]); setDone(0); setErrs(0); setPage(1);

    for (let i = 0; i < stocks.length; i += BATCH) {
      if (abort.current) break;
      const batch = stocks.slice(i, i + BATCH);
      await Promise.allSettled(batch.map(async s => {
        if (abort.current) return;
        try {
          const res  = await fetch(`/api/chart/${encodeURIComponent(s.Symbol + ".NS")}?interval=1mo&range=3mo`);
          const data = await res.json();
          const bars: { date: string; open: number; high: number; low: number; close: number }[] = data.bars || [];
          if (bars.length < 3) return;

          const now    = new Date();
          const thisYM = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
          const complete     = bars.filter(b => b.date.substring(0, 7) < thisYM);
          const currentMonth = bars.find(b => b.date.substring(0, 7) === thisYM);
          if (complete.length < 2) return;

          const m    = complete.length;
          const last = complete[m - 1];
          const prev = complete[m - 2];

          let hlcCurr: typeof bars[0], hlcPrev: typeof bars[0], cmp: number;

          if (mode === "current_month") {
            hlcCurr = last;
            hlcPrev = prev;
            cmp     = currentMonth?.close ?? last.close;
          } else {
            if (!currentMonth) return;
            hlcCurr = currentMonth;
            hlcPrev = last;
            cmp     = currentMonth.close;
          }

          const currPivots = calculateFloorPivots(hlcCurr.high, hlcCurr.low, hlcCurr.close);
          const prevPivots = calculateFloorPivots(hlcPrev.high, hlcPrev.low, hlcPrev.close);
          if (!isInsideMonth(currPivots, prevPivots)) return;

          const bp   = findBuyPoint(cmp, currPivots);
          const sl   = findStopLoss(cmp, currPivots);
          const trend: "Higher" | "Lower" | "Equal" =
            currPivots.PP > prevPivots.PP ? "Higher" :
            currPivots.PP < prevPivots.PP ? "Lower"  : "Equal";

          setResults(r => [...r, {
            symbol: s.Symbol, name: s.Name, cmp,
            currentPivots: currPivots, previousPivots: prevPivots,
            buyPoint: bp, stopLoss: sl, ppTrend: trend,
            currentPivotSourceMonth:  hlcCurr.date.substring(0, 7),
            previousPivotSourceMonth: hlcPrev.date.substring(0, 7),
          }]);
        } catch { setErrs(e => e + 1); }
      }));
      setDone(c => Math.min(c + BATCH, stocks.length));
      await new Promise(r => setTimeout(r, 120));
    }
    setScanning(false);
  }, [scanning, stocks, mode]);

  const stopScan = () => { abort.current = true; setScanning(false); };

  const exportCsv = () => {
    const hdr  = ["Symbol","Name","CMP","PP","Buy","SL","Risk%","PP Trend"];
    const rows = sorted.map(r => [
      r.symbol, `"${r.name}"`, n2(r.cmp), n2(r.currentPivots.PP),
      n2(r.buyPoint), n2(r.stopLoss), n2(risk(r.buyPoint, r.stopLoss), 1), r.ppTrend,
    ]);
    const csv  = [hdr, ...rows].map(r => r.join(",")).join("\n");
    const a    = document.createElement("a");
    a.href     = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `pivots-${idx}-${new Date().toISOString().slice(0,10)}.csv`;
    a.click();
  };

  // ── Tiny helpers ───────────────────────────────────────────────────────────
  const Caret = ({ k }: { k: SortKey }) => {
    if (sortKey !== k) return <span style={{ color: "var(--t3)", fontSize: 10 }}>↕</span>;
    return sortDir === "asc"
      ? <ChevronUp   size={11} style={{ color: "var(--green)" }} />
      : <ChevronDown size={11} style={{ color: "var(--green)" }} />;
  };

  // ── Table columns ──────────────────────────────────────────────────────────
  const cols: { key: SortKey; label: string; align: "left" | "right" | "center" }[] = [
    { key: "symbol",   label: "Symbol",    align: "left"   },
    { key: "cmp",      label: "CMP",       align: "right"  },
    { key: "buyPoint", label: "Buy",       align: "right"  },
    { key: "stopLoss", label: "SL",        align: "right"  },
    { key: "riskPct",  label: "Risk %",    align: "right"  },
    { key: "ppTrend",  label: "PP Trend",  align: "center" },
  ];

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="max-w-6xl mx-auto" style={{ display: "flex", height: "calc(100vh - 32px)", overflow: "hidden", background: "transparent", margin: "16px auto", borderRadius: 16, border: "1px solid var(--border)", boxShadow: "0 0 40px rgba(0, 0, 0, 0.3)" }}>

      {/* ── Desktop sidebar ─────────────────────────────────────────────────── */}
      <div style={{
        width: 220, flexShrink: 0, borderRight: "1px solid var(--border)",
        overflowY: "auto", display: "none",
      }}
        className="lg-sidebar"
      >
        <div style={{ display: "flex", flexDirection: "column", height: "100%", padding: "28px 24px", gap: 36, background: "linear-gradient(180deg, rgba(26, 26, 46, 0.5) 0%, rgba(10, 10, 15, 0.8) 100%)", backdropFilter: "blur(20px)", borderRight: "1px solid var(--border)" }}>
          <div style={{ marginBottom: 8 }}>
            <div style={{ color: "var(--t1)", fontSize: 18, fontWeight: 800, letterSpacing: "-0.02em", background: "linear-gradient(135deg, #fff 0%, #a0aec0 100%)", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent", backgroundClip: "text" }}>
              Inside Value Pivots
            </div>
            <div style={{ color: "var(--green)", fontSize: 18, fontWeight: 800, letterSpacing: "-0.02em", textShadow: "0 0 20px rgba(0, 255, 136, 0.5)" }}>
              Scanner
            </div>
          </div>

          <div>
            <div style={{ color: "var(--t3)", fontSize: 10, letterSpacing: "0.12em", textTransform: "uppercase", marginBottom: 10 }}>
              Universe
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              {INDEX_KEYS.map(k => {
                const active = k === idx;
                return (
                  <button key={k} onClick={() => { if (!scanning) setIdx(k); }}
                    disabled={scanning}
                    style={{
                      display: "flex", alignItems: "center", justifyContent: "space-between",
                      padding: "10px 12px", borderRadius: 8, cursor: scanning ? "not-allowed" : "pointer",
                      background: active ? "linear-gradient(135deg, rgba(0, 255, 136, 0.15) 0%, rgba(0, 255, 136, 0.05) 100%)" : "transparent",
                      border: active ? "1px solid rgba(0, 255, 136, 0.3)" : "1px solid transparent",
                      opacity: scanning && !active ? 0.35 : 1,
                      transition: "all 0.2s ease",
                      boxShadow: active ? "0 0 20px rgba(0, 255, 136, 0.2)" : "none",
                    }}
                  >
                    <div style={{ textAlign: "left" }}>
                      <div style={{ color: active ? "var(--t1)" : "var(--t2)", fontSize: 12, fontWeight: active ? 600 : 400 }}>
                        {INDICES[k].label}
                      </div>
                      <div style={{ color: "var(--t3)", fontSize: 10 }}>
                        {INDICES[k].sub}
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      {idxLoading && active && (
                        <div style={{ width: 10, height: 10, borderRadius: "50%", border: "1.5px solid var(--border2)", borderTopColor: "var(--t2)", animation: "spin 0.7s linear infinite" }} />
                      )}
                      {!idxLoading && active && stocks.length > 0 && (
                        <span style={{ color: "var(--t3)", fontSize: 10 }}>{stocks.length}</span>
                      )}
                      {active && (
                        <div style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--green)", boxShadow: "0 0 10px rgba(0, 255, 136, 0.6)" }} />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
            {idxError && (
              <div style={{ marginTop: 10, padding: "8px 10px", borderRadius: 4, background: "#1a0a0a", border: "1px solid #3d1515", color: "#f87171", fontSize: 10, display: "flex", gap: 6, alignItems: "flex-start" }}>
                <AlertCircle size={11} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>{idxError}</span>
              </div>
            )}
          </div>

          <div>
            <div style={{ color: "var(--t3)", fontSize: 10, letterSpacing: "0.12em", textTransform: "uppercase", marginBottom: 10 }}>
              Period
            </div>
            <div style={{ display: "flex", gap: 2, background: "rgba(255, 255, 255, 0.05)", borderRadius: 8, padding: 2, backdropFilter: "blur(10px)" }}>
              {(["current_month", "next_month"] as const).map(m => (
                <button key={m} onClick={() => setMode(m)} disabled={scanning}
                  style={{
                    flex: 1, padding: "8px 0", border: "none", borderRadius: 6, cursor: "pointer",
                    background: mode === m ? "linear-gradient(135deg, rgba(77, 171, 247, 0.2) 0%, rgba(77, 171, 247, 0.1) 100%)" : "transparent",
                    color: mode === m ? "var(--t1)" : "var(--t2)",
                    fontSize: 11, fontWeight: mode === m ? 600 : 400,
                    transition: "all 0.2s ease",
                    boxShadow: mode === m ? "0 0 15px rgba(77, 171, 247, 0.2)" : "none",
                  }}
                >
                  {m === "current_month" ? "Current" : "Next"}
                </button>
              ))}
            </div>
            <div style={{ color: "var(--t3)", fontSize: 10, marginTop: 6, textAlign: "center" }}>
              {monthLabel}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {!scanning ? (
              <button onClick={runScan}
                disabled={idxLoading || !!idxError || !stocks.length}
                style={{
                  padding: "12px 0", borderRadius: 10, border: "none",
                  background: "linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)", color: "#0a0a0f",
                  fontSize: 13, fontWeight: 700, cursor: "pointer",
                  opacity: idxLoading || !!idxError || !stocks.length ? 0.35 : 1,
                  letterSpacing: "0.05em",
                  boxShadow: "0 4px 20px rgba(0, 255, 136, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.2)",
                  transition: "all 0.2s ease",
                }}
              >
                {idxLoading ? "Loading…" : `Scan ${stocks.length || ""} stocks`}
              </button>
            ) : (
              <button onClick={stopScan}
                style={{
                  padding: "12px 0", borderRadius: 10, background: "transparent",
                  border: "1px solid rgba(255, 77, 109, 0.3)", color: "var(--red)",
                  fontSize: 13, fontWeight: 600, cursor: "pointer",
                  boxShadow: "0 0 15px rgba(255, 77, 109, 0.2)",
                  transition: "all 0.2s ease",
                }}
              >
                Stop
              </button>
            )}
            {results.length > 0 && !scanning && (
              <button onClick={exportCsv}
                style={{
                  padding: "10px 0", borderRadius: 10, background: "rgba(255, 255, 255, 0.03)",
                  border: "1px solid rgba(255, 255, 255, 0.1)", color: "var(--t2)",
                  fontSize: 12, cursor: "pointer",
                  transition: "all 0.2s ease",
                }}
              >
                Export CSV
              </button>
            )}
          </div>

          {(scanning || done > 0) && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ height: 1, background: "var(--border)", borderRadius: 1, overflow: "hidden" }}>
                <div
                  className={scanning ? "scan-bar" : ""}
                  style={{ height: "100%", width: `${pct}%`, background: scanning ? undefined : "var(--green)", transition: "width 0.3s" }}
                />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", color: "var(--t3)", fontSize: 10 }}>
                <span>{done} / {stocks.length} scanned</span>
                <span style={{ color: "var(--green)" }}>{results.length} found</span>
              </div>
              {errs > 0 && (
                <div style={{ color: "var(--t3)", fontSize: 10 }}>{errs} errors</div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ── Mobile drawer ───────────────────────────────────────────────────── */}
      {drawer && (
        <div style={{ position: "fixed", inset: 0, zIndex: 50 }}>
          <div
            onClick={() => setDrawer(false)}
            style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.7)" }}
          />
          <div className="drawer"
            style={{ position: "absolute", top: 0, left: 0, bottom: 0, width: 240, backdropFilter: "blur(20px)", borderRight: "1px solid var(--border)", overflowY: "auto" }}
          >
            <div style={{ display: "flex", justifyContent: "flex-end", padding: "12px 12px 0" }}>
              <button onClick={() => setDrawer(false)} style={{ background: "none", border: "none", color: "var(--t2)", cursor: "pointer", padding: 4 }}>
                <X size={15} />
              </button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", height: "100%", padding: "28px 24px", gap: 36, background: "linear-gradient(180deg, rgba(26, 26, 46, 0.5) 0%, rgba(10, 10, 15, 0.8) 100%)", backdropFilter: "blur(20px)", borderRight: "1px solid var(--border)" }}>
              <div style={{ marginBottom: 8 }}>
                <div style={{ color: "var(--t1)", fontSize: 18, fontWeight: 800, letterSpacing: "-0.02em", background: "linear-gradient(135deg, #fff 0%, #a0aec0 100%)", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent", backgroundClip: "text" }}>
                  Inside Value Pivots
                </div>
                <div style={{ color: "var(--green)", fontSize: 18, fontWeight: 800, letterSpacing: "-0.02em", textShadow: "0 0 20px rgba(0, 255, 136, 0.5)" }}>
                  Scanner
                </div>
              </div>

              <div>
                <div style={{ color: "var(--t3)", fontSize: 10, letterSpacing: "0.12em", textTransform: "uppercase", marginBottom: 10 }}>
                  Universe
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  {INDEX_KEYS.map(k => {
                    const active = k === idx;
                    return (
                      <button key={k} onClick={() => { if (!scanning) setIdx(k); }}
                        disabled={scanning}
                        style={{
                          display: "flex", alignItems: "center", justifyContent: "space-between",
                          padding: "10px 12px", borderRadius: 8, cursor: scanning ? "not-allowed" : "pointer",
                          background: active ? "linear-gradient(135deg, rgba(0, 255, 136, 0.15) 0%, rgba(0, 255, 136, 0.05) 100%)" : "transparent",
                          border: active ? "1px solid rgba(0, 255, 136, 0.3)" : "1px solid transparent",
                          opacity: scanning && !active ? 0.35 : 1,
                          transition: "all 0.2s ease",
                          boxShadow: active ? "0 0 20px rgba(0, 255, 136, 0.2)" : "none",
                        }}
                      >
                        <div style={{ textAlign: "left" }}>
                          <div style={{ color: active ? "var(--t1)" : "var(--t2)", fontSize: 12, fontWeight: active ? 600 : 400 }}>
                            {INDICES[k].label}
                          </div>
                          <div style={{ color: "var(--t3)", fontSize: 10 }}>
                            {INDICES[k].sub}
                          </div>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          {idxLoading && active && (
                            <div style={{ width: 10, height: 10, borderRadius: "50%", border: "1.5px solid var(--border2)", borderTopColor: "var(--t2)", animation: "spin 0.7s linear infinite" }} />
                          )}
                          {!idxLoading && active && stocks.length > 0 && (
                            <span style={{ color: "var(--t3)", fontSize: 10 }}>{stocks.length}</span>
                          )}
                          {active && (
                            <div style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--green)", boxShadow: "0 0 10px rgba(0, 255, 136, 0.6)" }} />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
                {idxError && (
                  <div style={{ marginTop: 10, padding: "8px 10px", borderRadius: 4, background: "#1a0a0a", border: "1px solid #3d1515", color: "#f87171", fontSize: 10, display: "flex", gap: 6, alignItems: "flex-start" }}>
                    <AlertCircle size={11} style={{ flexShrink: 0, marginTop: 1 }} />
                    <span>{idxError}</span>
                  </div>
                )}
              </div>

              <div>
                <div style={{ color: "var(--t3)", fontSize: 10, letterSpacing: "0.12em", textTransform: "uppercase", marginBottom: 10 }}>
                  Period
                </div>
                <div style={{ display: "flex", gap: 2, background: "rgba(255, 255, 255, 0.05)", borderRadius: 8, padding: 2, backdropFilter: "blur(10px)" }}>
                  {(["current_month", "next_month"] as const).map(m => (
                    <button key={m} onClick={() => setMode(m)} disabled={scanning}
                      style={{
                        flex: 1, padding: "8px 0", border: "none", borderRadius: 6, cursor: "pointer",
                        background: mode === m ? "linear-gradient(135deg, rgba(77, 171, 247, 0.2) 0%, rgba(77, 171, 247, 0.1) 100%)" : "transparent",
                        color: mode === m ? "var(--t1)" : "var(--t2)",
                        fontSize: 11, fontWeight: mode === m ? 600 : 400,
                        transition: "all 0.2s ease",
                        boxShadow: mode === m ? "0 0 15px rgba(77, 171, 247, 0.2)" : "none",
                      }}
                    >
                      {m === "current_month" ? "Current" : "Next"}
                    </button>
                  ))}
                </div>
                <div style={{ color: "var(--t3)", fontSize: 10, marginTop: 6, textAlign: "center" }}>
                  {monthLabel}
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {!scanning ? (
                  <button onClick={runScan}
                    disabled={idxLoading || !!idxError || !stocks.length}
                    style={{
                      padding: "12px 0", borderRadius: 10, border: "none",
                      background: "linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)", color: "#0a0a0f",
                      fontSize: 13, fontWeight: 700, cursor: "pointer",
                      opacity: idxLoading || !!idxError || !stocks.length ? 0.35 : 1,
                      letterSpacing: "0.05em",
                      boxShadow: "0 4px 20px rgba(0, 255, 136, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.2)",
                      transition: "all 0.2s ease",
                    }}
                  >
                    {idxLoading ? "Loading…" : `Scan ${stocks.length || ""} stocks`}
                  </button>
                ) : (
                  <button onClick={stopScan}
                    style={{
                      padding: "12px 0", borderRadius: 10, background: "transparent",
                      border: "1px solid rgba(255, 77, 109, 0.3)", color: "var(--red)",
                      fontSize: 13, fontWeight: 600, cursor: "pointer",
                      boxShadow: "0 0 15px rgba(255, 77, 109, 0.2)",
                      transition: "all 0.2s ease",
                    }}
                  >
                    Stop
                  </button>
                )}
                {results.length > 0 && !scanning && (
                  <button onClick={exportCsv}
                    style={{
                      padding: "10px 0", borderRadius: 10, background: "rgba(255, 255, 255, 0.03)",
                      border: "1px solid rgba(255, 255, 255, 0.1)", color: "var(--t2)",
                      fontSize: 12, cursor: "pointer",
                      transition: "all 0.2s ease",
                    }}
                  >
                    Export CSV
                  </button>
                )}
              </div>

              {(scanning || done > 0) && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ height: 1, background: "var(--border)", borderRadius: 1, overflow: "hidden" }}>
                    <div
                      className={scanning ? "scan-bar" : ""}
                      style={{ height: "100%", width: `${pct}%`, background: scanning ? undefined : "var(--green)", transition: "width 0.3s" }}
                    />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", color: "var(--t3)", fontSize: 10 }}>
                    <span>{done} / {stocks.length} scanned</span>
                    <span style={{ color: "var(--green)" }}>{results.length} found</span>
                  </div>
                  {errs > 0 && (
                    <div style={{ color: "var(--t3)", fontSize: 10 }}>{errs} errors</div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Main ────────────────────────────────────────────────────────────── */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, overflow: "hidden" }}>

        {/* Top bar */}
        <div style={{
          display: "flex", alignItems: "center", gap: 12,
          padding: "0 24px", height: 56, borderBottom: "1px solid var(--border)",
          flexShrink: 0, background: "rgba(10, 10, 15, 0.5)", backdropFilter: "blur(10px)",
        }}>
          <button className="mobile-menu" onClick={() => setDrawer(true)}
            style={{ background: "none", border: "none", color: "var(--t2)", cursor: "pointer", padding: 4, display: "none" }}>
            <Menu size={16} />
          </button>

          <span style={{ color: "var(--t2)", fontSize: 12, fontWeight: 500 }}>
            Inside Month ·{" "}
            <span style={{ color: "var(--t1)", fontWeight: 600 }}>{INDICES[idx].sub}</span>
            {" · "}
            <span style={{ color: "var(--t2)" }}>{monthLabel}</span>
          </span>

          <div style={{ flex: 1 }} />

          {scanning && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 12px", borderRadius: 20, background: "rgba(0, 255, 136, 0.1)", border: "1px solid rgba(0, 255, 136, 0.2)" }}>
              <div className="pulse" style={{ width: 8, height: 8, borderRadius: "50%", background: "var(--green)", boxShadow: "0 0 10px rgba(0, 255, 136, 0.6)" }} />
              <span style={{ color: "var(--green)", fontSize: 11, fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase" }}>scanning</span>
            </div>
          )}

          {results.length > 0 && (
            <span style={{ padding: "6px 12px", borderRadius: 20, background: "rgba(0, 255, 136, 0.1)", border: "1px solid rgba(0, 255, 136, 0.2)", color: "var(--green)", fontSize: 12, fontWeight: 600 }}>
              {results.length} setups
            </span>
          )}
        </div>

        {/* Content */}
        <div style={{ flex: 1, overflowY: "auto", padding: 16 }}>

          {/* Loading index */}
          {idxLoading && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", color: "var(--t3)", fontSize: 11 }}>
              Loading {INDICES[idx].sub}…
            </div>
          )}

          {/* Index error */}
          {!idxLoading && idxError && (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100%", gap: 12 }}>
              <AlertCircle size={20} style={{ color: "var(--red)" }} />
              <div style={{ color: "var(--t2)", fontSize: 12 }}>Failed to load {INDICES[idx].sub}</div>
              <div style={{ color: "var(--t3)", fontSize: 11, maxWidth: 340, textAlign: "center" }}>
                {idxError}. Make sure <code style={{ color: "var(--t2)" }}>{INDICES[idx].file}</code> exists in <code style={{ color: "var(--t2)" }}>/public</code>.
              </div>
            </div>
          )}

          {/* Empty / ready */}
          {!idxLoading && !idxError && results.length === 0 && !scanning && (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100%", gap: 16 }}>
              <div style={{ color: "var(--t3)", fontSize: 11 }}>
                {stocks.length} stocks loaded · {INDICES[idx].sub}
              </div>
              <button onClick={runScan}
                style={{ padding: "8px 20px", borderRadius: 4, background: "var(--green)", color: "#000", border: "none", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>
                Scan now
              </button>
            </div>
          )}

          {/* Skeleton */}
          {scanning && results.length === 0 && (
            <div style={{ padding: "12px 0" }}>
              {Array.from({ length: 12 }).map((_, i) => (
                <div key={i} className="skeleton"
                  style={{ height: 40, margin: "0 0 1px", animationDelay: `${i * 0.07}s` }}
                />
              ))}
            </div>
          )}

          {/* Results table */}
          {results.length > 0 && (
            <table style={{ width: "100%", borderCollapse: "collapse", background: "rgba(20, 20, 30, 0.3)", backdropFilter: "blur(10px)", borderRadius: 12, overflow: "hidden", border: "1px solid var(--border)", margin: 0 }}>
              <thead>
                <tr>
                  {cols.map(c => (
                    <th key={c.key} onClick={() => sort(c.key)}
                      style={{
                        padding: "14px 20px", textAlign: c.align, cursor: "pointer", userSelect: "none",
                        color: sortKey === c.key ? "var(--t1)" : "var(--t3)",
                        fontSize: 11, fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase",
                        borderBottom: "1px solid var(--border)", background: "rgba(10, 10, 15, 0.8)", backdropFilter: "blur(10px)",
                        position: "sticky", top: 0, zIndex: 5, whiteSpace: "nowrap",
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        {c.label} <Caret k={c.key} />
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pageRows.map((r, i) => {
                  const rsk = risk(r.buyPoint, r.stopLoss);
                  const gi  = sorted.indexOf(r);
                  return (
                    <tr key={r.symbol} className="row-in"
                      onClick={() => setModal(gi)}
                      style={{ cursor: "pointer", animationDelay: `${i * 0.025}s`, borderBottom: "1px solid var(--border)" }}
                      onMouseEnter={e => (e.currentTarget.style.background = "rgba(0, 255, 136, 0.05)")}
                      onMouseLeave={e => (e.currentTarget.style.background = "transparent")}
                    >
                      <td style={{ padding: "14px 20px" }}>
                        <div style={{ color: "var(--t1)", fontSize: 13, fontWeight: 700, marginBottom: 2 }}>
                          {r.symbol}
                        </div>
                        <div style={{ color: "var(--t3)", fontSize: 11, maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {r.name}
                        </div>
                      </td>
                      <td style={{ padding: "14px 20px", textAlign: "right", color: "var(--t2)", fontSize: 13, fontWeight: 500 }}>
                        ₹{n2(r.cmp)}
                      </td>
                      <td style={{ padding: "14px 20px", textAlign: "right" }}>
                        <span style={{ color: "var(--green)", fontSize: 13, fontWeight: 600 }}>
                          {r.buyPoint ? `₹${n2(r.buyPoint)}` : "—"}
                        </span>
                      </td>
                      <td style={{ padding: "14px 20px", textAlign: "right" }}>
                        <span style={{ color: "var(--red)", fontSize: 13, fontWeight: 600 }}>
                          {r.stopLoss ? `₹${n2(r.stopLoss)}` : "—"}
                        </span>
                      </td>
                      <td style={{ padding: "14px 20px", textAlign: "right" }}>
                        <span style={{
                          fontSize: 13, fontWeight: 600,
                          color: rsk == null ? "var(--t3)" : rsk < 5 ? "var(--green)" : rsk < 10 ? "var(--amber)" : "var(--red)",
                        }}>
                          {rsk != null ? `${rsk.toFixed(1)}%` : "—"}
                        </span>
                      </td>
                      <td style={{ padding: "14px 20px", textAlign: "center" }}>
                        <span style={{
                          display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600,
                          color: r.ppTrend === "Higher" ? "var(--green)" : r.ppTrend === "Lower" ? "var(--red)" : "var(--t3)",
                        }}>
                          {r.ppTrend === "Higher" ? <TrendingUp size={10} />
                            : r.ppTrend === "Lower" ? <TrendingDown size={10} />
                            : <Minus size={10} />}
                          {r.ppTrend}
                        </span>
                      </td>
                    </tr>
                  );
                })}

                {/* Live scan row */}
                {scanning && (
                  <tr>
                    <td colSpan={6} style={{ padding: "10px 16px", borderBottom: "1px solid var(--border)" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <div className="pulse" style={{ width: 5, height: 5, borderRadius: "50%", background: "var(--green)", flexShrink: 0 }} />
                        <div style={{ color: "var(--t3)", fontSize: 10 }}>
                          {done} / {stocks.length}
                        </div>
                        <div style={{ flex: 1, maxWidth: 100, height: 1, background: "var(--border)", overflow: "hidden" }}>
                          <div className="scan-bar" style={{ height: "100%", width: `${pct}%` }} />
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>

        {/* Pagination */}
        {pages > 1 && (
          <div style={{
            display: "flex", alignItems: "center", justifyContent: "space-between",
            padding: "0 16px", height: 44, borderTop: "1px solid var(--border)", flexShrink: 0,
          }}>
            <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}
              style={{ background: "none", border: "none", color: page === 1 ? "var(--t3)" : "var(--t2)", cursor: page === 1 ? "not-allowed" : "pointer", padding: "4px 8px", display: "flex", alignItems: "center", gap: 4, fontSize: 11 }}>
              <ChevronLeft size={13} /> Prev
            </button>

            <div style={{ display: "flex", gap: 2 }}>
              {Array.from({ length: Math.min(pages, 9) }).map((_, i) => {
                const p = i + 1;
                return (
                  <button key={p} onClick={() => setPage(p)}
                    style={{
                      width: 26, height: 26, borderRadius: 4, border: "none", fontSize: 11, cursor: "pointer",
                      background: page === p ? "var(--green)" : "transparent",
                      color: page === p ? "#000" : "var(--t3)",
                      fontWeight: page === p ? 700 : 400,
                    }}>
                    {p}
                  </button>
                );
              })}
              {pages > 9 && <span style={{ color: "var(--t3)", fontSize: 11, padding: "0 4px" }}>…{pages}</span>}
            </div>

            <button onClick={() => setPage(p => Math.min(pages, p + 1))} disabled={page === pages}
              style={{ background: "none", border: "none", color: page === pages ? "var(--t3)" : "var(--t2)", cursor: page === pages ? "not-allowed" : "pointer", padding: "4px 8px", display: "flex", alignItems: "center", gap: 4, fontSize: 11 }}>
              Next <ChevronRight size={13} />
            </button>
          </div>
        )}
      </div>

      {modal !== null && (
        <ChartModal results={sorted} initialIndex={modal} onClose={() => setModal(null)} />
      )}

      {/* Responsive CSS via style tag — avoids Tailwind breakpoint conflicts */}
      <style>{`
        @keyframes spin { to { transform: rotate(360deg); } }
        @media (min-width: 1024px) {
          .lg-sidebar { display: flex !important; flex-direction: column; }
          .mobile-menu { display: none !important; }
        }
        @media (max-width: 1023px) {
          .mobile-menu { display: flex !important; }
        }
        @media (max-width: 768px) {
          .max-w-6xl { margin: 0 !important; border-radius: 0 !important; border: none !important; height: 100vh !important; }
        }
      `}</style>
    </div>
  );
}
