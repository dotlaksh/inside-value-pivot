"use client";

import React, { useEffect, useRef, useCallback } from "react";
import { X, ChevronLeft, ChevronRight, TrendingUp, TrendingDown } from "lucide-react";
import { PIVOT_LABELS, pivotColor, PivotLevels } from "@/lib/pivots";
import type { OHLCBar } from "@/lib/yahoo";

export interface ScanResult {
  symbol: string;
  name: string;
  cmp: number;
  currentPivots: PivotLevels;
  previousPivots: PivotLevels;
  buyPoint: number | null;
  stopLoss: number | null;
  ppTrend: "Higher" | "Lower" | "Equal";
  /** YYYY-MM string of the month whose HLC was used to compute currentPivots */
  currentPivotSourceMonth: string;
  /** YYYY-MM string of the month whose HLC was used to compute previousPivots */
  previousPivotSourceMonth: string;
}

interface ChartModalProps {
  results: ScanResult[];
  initialIndex: number;
  onClose: () => void;
}

function fmt(n: number | null | undefined): string {
  if (n == null || !isFinite(n)) return "—";
  return n.toFixed(2);
}

export default function ChartModal({ results, initialIndex, onClose }: ChartModalProps) {
  const [idx, setIdx] = React.useState(initialIndex);
  const [bars, setBars] = React.useState<OHLCBar[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<any>(null);
  const seriesRef = useRef<any>(null);

  const current = results[idx];

  // Navigation
  const prev = useCallback(() => setIdx((i) => Math.max(0, i - 1)), []);
  const next = useCallback(() => setIdx((i) => Math.min(results.length - 1, i + 1)), [results.length]);

  // Keyboard navigation
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") prev();
      if (e.key === "ArrowRight") next();
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [prev, next, onClose]);

  // Fetch chart data when stock changes
  useEffect(() => {
    if (!current) return;
    setLoading(true);
    setError(null);
    setBars([]);

    fetch(`/api/chart/${encodeURIComponent(current.symbol + ".NS")}?interval=1d&range=3mo`)
      .then((r) => r.json())
      .then((d) => {
        if (d.error) throw new Error(d.error);
        setBars(d.bars || []);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [current?.symbol]);

  // Init or update chart
  useEffect(() => {
    if (!chartContainerRef.current || loading || bars.length === 0) return;

    const initChart = async () => {
      const { createChart, ColorType, CrosshairMode } = await import("lightweight-charts");

      // Destroy existing chart
      if (chartRef.current) {
        chartRef.current.remove();
        chartRef.current = null;
        seriesRef.current = null;
      }

      const container = chartContainerRef.current!;
      const chart = createChart(container, {
        layout: {
          background: { type: ColorType.Solid, color: "#0c0c0c" },
          textColor: "#555",
          fontFamily: "'SF Mono', 'JetBrains Mono', ui-monospace, monospace",
          fontSize: 10,
        },
        grid: {
          vertLines: { visible: false },
          horzLines: { visible: false },
        },
        crosshair: {
          mode: CrosshairMode.Normal,
          vertLine: { color: "#252525", width: 1, style: 2 },
          horzLine: { color: "#252525", width: 1, style: 2 },
        },
        rightPriceScale: {
          borderColor: "#1e1e1e",
          textColor: "#555",
        },
        timeScale: {
          borderColor: "#1e1e1e",
          timeVisible: true,
          secondsVisible: false,
          rightOffset: 10,
        },
        width: container.clientWidth,
        height: container.clientHeight,
      });

      const series = chart.addCandlestickSeries({
        upColor: "#00d26a",
        downColor: "#ff4757",
        borderUpColor: "#00d26a",
        borderDownColor: "#ff4757",
        wickUpColor: "#00d26a",
        wickDownColor: "#ff4757",
        priceScaleId: "right",
      });

      const chartData = bars.map((b) => ({
        time: b.date.split("T")[0] as any,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      }));
      series.setData(chartData);

      // ── Volume histogram ───────────────────────────────────────────────
      // Separate overlay scale so volume never crowds the candles
      const volumeSeries = chart.addHistogramSeries({
        priceFormat: { type: "volume" },
        priceScaleId: "volume",
      });

      // Volume pane occupies bottom ~20% of the chart area
      chart.priceScale("volume").applyOptions({
        scaleMargins: { top: 0.82, bottom: 0 },
        borderVisible: false,
      });

      // Push candles upward to leave room for volume
      chart.priceScale("right").applyOptions({
        scaleMargins: { top: 0.05, bottom: 0.22 },
      });

      const volumeData = bars.map((b) => ({
        time: b.date.split("T")[0] as any,
        value: b.volume,
        // Green for up-days, red for down-days — semi-transparent so it feels subtle
        color: b.close >= b.open ? "#00d26a55" : "#ff475755",
      }));
      volumeSeries.setData(volumeData);

      // Draw pivot lines
      const pivots = current.currentPivots;
      const pivotLines: { price: number; color: string; label: string }[] = [
        { price: pivots.R5, color: "#00d26a44", label: "R5" },
        { price: pivots.R4, color: "#00d26a33", label: "R4" },
        { price: pivots.R3, color: "#00d26a33", label: "R3" },
        { price: pivots.R2, color: "#00d26a44", label: "R2" },
        { price: pivots.R1, color: "#00d26a66", label: "R1" },
        { price: pivots.PP, color: "#3d9bff88", label: "PP" },
        { price: pivots.S1, color: "#ff475766", label: "S1" },
        { price: pivots.S2, color: "#ff475744", label: "S2" },
        { price: pivots.S3, color: "#ff475733", label: "S3" },
        { price: pivots.S4, color: "#ff475733", label: "S4" },
        { price: pivots.S5, color: "#ff475744", label: "S5" },
      ];

      pivotLines.forEach(({ price, color }) => {
        if (!isFinite(price)) return;
        series.createPriceLine({
          price,
          color,
          lineWidth: 1,
          lineStyle: 2, // Dashed
          axisLabelVisible: false,
        });
      });

      // Buy point line
      if (current.buyPoint) {
        series.createPriceLine({
          price: current.buyPoint,
          color: "#00d26a",
          lineWidth: 2,
          lineStyle: 0,
          axisLabelVisible: true,
          title: "BUY",
        });
      }

      // Stop loss line
      if (current.stopLoss) {
        series.createPriceLine({
          price: current.stopLoss,
          color: "#ff4757",
          lineWidth: 2,
          lineStyle: 0,
          axisLabelVisible: true,
          title: "SL",
        });
      }

      chart.timeScale().fitContent();

      chartRef.current = chart;
      seriesRef.current = series;

      // Responsive resize
      const ro = new ResizeObserver(() => {
        if (chartRef.current && container) {
          chartRef.current.applyOptions({
            width: container.clientWidth,
            height: container.clientHeight,
          });
        }
      });
      ro.observe(container);
      return () => ro.disconnect();
    };

    initChart();

    return () => {
      if (chartRef.current) {
        chartRef.current.remove();
        chartRef.current = null;
      }
    };
  }, [bars, loading, current]);

  if (!current) return null;

  const { currentPivots, previousPivots, buyPoint, stopLoss, ppTrend, cmp } = current;
  const riskPct = buyPoint && stopLoss && buyPoint > 0
    ? ((Math.abs(buyPoint - stopLoss) / buyPoint) * 100).toFixed(1)
    : null;

  const S = {
    overlay: {
      position: "fixed" as const, inset: 0, zIndex: 50,
      display: "flex", alignItems: "center", justifyContent: "center",
      background: "rgba(0,0,0,0.85)", padding: 16,
    },
    modal: {
      position: "relative" as const,
      width: "100%", maxWidth: 1000,
      height: "min(88vh, 660px)",
      display: "flex", flexDirection: "column" as const,
      background: "#0c0c0c",
      border: "1px solid #1e1e1e",
      overflow: "hidden",
    },
    header: {
      display: "flex", alignItems: "center", gap: 16,
      padding: "0 16px", height: 48, flexShrink: 0,
      borderBottom: "1px solid #1e1e1e",
    },
    body: { display: "flex", flex: 1, minHeight: 0 },
    footer: {
      display: "flex", alignItems: "center", justifyContent: "space-between",
      padding: "0 16px", height: 40, flexShrink: 0,
      borderTop: "1px solid #1e1e1e",
    },
  };

  return (
    <div style={S.overlay} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div style={S.modal}>

        {/* ── Header ─────────────────────────────────────────────────────── */}
        <div style={S.header}>
          {/* Symbol + name */}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
              <span style={{ color: "#e2e2e2", fontSize: 13, fontWeight: 700 }}>
                {current.symbol}
              </span>
              <span style={{ color: "#444", fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 200 }}>
                {current.name}
              </span>
            </div>
            {/* Source month audit */}
            <div style={{ display: "flex", gap: 8, marginTop: 2, alignItems: "center" }}>
              <span style={{ color: "#333", fontSize: 10 }}>
                curr pivot ← <span style={{ color: "#3b82f6" }}>{current.currentPivotSourceMonth}</span>
              </span>
              <span style={{ color: "#252525" }}>·</span>
              <span style={{ color: "#333", fontSize: 10 }}>
                prev pivot ← <span style={{ color: "#666" }}>{current.previousPivotSourceMonth}</span>
              </span>
            </div>
          </div>

          {/* Stats */}
          <div style={{ display: "flex", gap: 20, flexShrink: 0 }}>
            <div style={{ textAlign: "right" }}>
              <div style={{ color: "#333", fontSize: 10, marginBottom: 1 }}>CMP</div>
              <div style={{ color: "#e2e2e2", fontSize: 13, fontWeight: 600 }}>₹{fmt(cmp)}</div>
            </div>
            {buyPoint && (
              <div style={{ textAlign: "right" }}>
                <div style={{ color: "#333", fontSize: 10, marginBottom: 1 }}>Buy</div>
                <div style={{ color: "#22c55e", fontSize: 13, fontWeight: 600 }}>₹{fmt(buyPoint)}</div>
              </div>
            )}
            {stopLoss && (
              <div style={{ textAlign: "right" }}>
                <div style={{ color: "#333", fontSize: 10, marginBottom: 1 }}>SL</div>
                <div style={{ color: "#ef4444", fontSize: 13, fontWeight: 600 }}>₹{fmt(stopLoss)}</div>
              </div>
            )}
            {riskPct && (
              <div style={{ textAlign: "right" }}>
                <div style={{ color: "#333", fontSize: 10, marginBottom: 1 }}>Risk</div>
                <div style={{ color: "#f59e0b", fontSize: 13, fontWeight: 600 }}>{riskPct}%</div>
              </div>
            )}
            <div style={{ textAlign: "right" }}>
              <div style={{ color: "#333", fontSize: 10, marginBottom: 1 }}>PP</div>
              <div style={{
                fontSize: 11, fontWeight: 600,
                color: ppTrend === "Higher" ? "#22c55e" : ppTrend === "Lower" ? "#ef4444" : "#666",
              }}>
                {ppTrend}
              </div>
            </div>
          </div>

          {/* Close */}
          <button onClick={onClose}
            style={{ background: "none", border: "none", color: "#444", cursor: "pointer", padding: 4, flexShrink: 0, display: "flex", alignItems: "center" }}
            onMouseEnter={e => (e.currentTarget.style.color = "#e2e2e2")}
            onMouseLeave={e => (e.currentTarget.style.color = "#444")}
          >
            <X size={16} />
          </button>
        </div>

        {/* ── Body ───────────────────────────────────────────────────────── */}
        <div style={S.body}>

          {/* Chart area */}
          <div style={{ flex: 1, position: "relative", minWidth: 0 }}>
            {loading && (
              <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "#0c0c0c" }}>
                <div style={{ color: "#333", fontSize: 11 }}>Loading…</div>
              </div>
            )}
            {error && !loading && (
              <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
                <div style={{ textAlign: "center" }}>
                  <div style={{ color: "#ef4444", fontSize: 11, marginBottom: 4 }}>Failed to load chart</div>
                  <div style={{ color: "#444", fontSize: 10 }}>{error}</div>
                </div>
              </div>
            )}
            <div ref={chartContainerRef} style={{ width: "100%", height: "100%", display: loading || error ? "none" : "block" }} />
          </div>

          {/* Pivot levels panel */}
          <div style={{
            width: 160, flexShrink: 0, borderLeft: "1px solid #1e1e1e",
            background: "#0c0c0c", display: "flex", flexDirection: "column",
            overflowY: "auto",
          }}
            className="pivot-panel"
          >
            <div style={{ padding: "10px 12px 6px", color: "#333", fontSize: 10, letterSpacing: "0.1em", textTransform: "uppercase", borderBottom: "1px solid #1a1a1a" }}>
              Pivot Levels
            </div>
            <div style={{ padding: "6px 8px", flex: 1 }}>
              {PIVOT_LABELS.map((key) => {
                const val        = currentPivots[key];
                const isAbove    = val > cmp;
                const isBelow    = val < cmp;
                const isBuy      = buyPoint  != null && Math.abs(val - buyPoint)  < 0.01;
                const isSl       = stopLoss  != null && Math.abs(val - stopLoss)  < 0.01;
                const isKeyLevel = isBuy || isSl;
                return (
                  <div key={key} style={{
                    display: "flex", justifyContent: "space-between", alignItems: "center",
                    padding: "4px 6px", borderRadius: 3, marginBottom: 1,
                    background: isKeyLevel ? (isBuy ? "#0d1f12" : "#1f0d0d") : "transparent",
                  }}>
                    <span style={{
                      fontSize: 10, fontWeight: 600, width: 24,
                      color: key === "PP" ? "#3b82f6" : key.startsWith("R") ? "#22c55e" : "#ef4444",
                    }}>
                      {key}
                    </span>
                    <span style={{
                      fontSize: 11,
                      color: key === "PP" ? "#3b82f6" : isAbove ? "#22c55e" : isBelow ? "#ef4444" : "#e2e2e2",
                    }}>
                      {isFinite(val) ? val.toFixed(0) : "—"}
                    </span>
                  </div>
                );
              })}
            </div>
            <div style={{ padding: "8px 12px", borderTop: "1px solid #1a1a1a", color: "#333", fontSize: 10 }}>
              Inside Month
            </div>
          </div>
        </div>

        {/* ── Carousel footer ─────────────────────────────────────────────── */}
        <div style={S.footer}>
          <button onClick={prev} disabled={idx === 0}
            style={{
              background: "none", border: "none", cursor: idx === 0 ? "not-allowed" : "pointer",
              color: idx === 0 ? "#252525" : "#555", fontSize: 11,
              display: "flex", alignItems: "center", gap: 4, padding: "4px 8px",
            }}
          >
            <ChevronLeft size={13} /> Prev
          </button>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {results.slice(Math.max(0, idx - 3), Math.min(results.length, idx + 4)).map((_, i) => {
              const absI = Math.max(0, idx - 3) + i;
              return (
                <div key={absI} onClick={() => setIdx(absI)}
                  style={{
                    height: 4, borderRadius: 2, cursor: "pointer", transition: "all 0.15s",
                    width: absI === idx ? 20 : 4,
                    background: absI === idx ? "#22c55e" : "#252525",
                  }}
                />
              );
            })}
            <span style={{ color: "#333", fontSize: 10, marginLeft: 4 }}>
              {idx + 1} / {results.length}
            </span>
          </div>

          <button onClick={next} disabled={idx === results.length - 1}
            style={{
              background: "none", border: "none", cursor: idx === results.length - 1 ? "not-allowed" : "pointer",
              color: idx === results.length - 1 ? "#252525" : "#555", fontSize: 11,
              display: "flex", alignItems: "center", gap: 4, padding: "4px 8px",
            }}
          >
            Next <ChevronRight size={13} />
          </button>
        </div>

      </div>

      <style>{`
        @media (max-width: 768px) { .pivot-panel { display: none !important; } }
      `}</style>
    </div>
  );
}