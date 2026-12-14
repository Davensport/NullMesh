import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Plus,
  Radio,
  RefreshCw,
  Square,
  Trash2,
  Trophy,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import {
  PARLAY_STAT_LABELS,
  evaluateParlay,
  parseDraftKingsSlipText,
  type LegLiveStatus,
  type ParlayDirection,
  type ParlayFeedState,
  type ParlayLeg,
  type ParlaySport,
  type ParlayStatType,
  type TrackedParlay,
} from '@nullmesh/core';

interface ParlayTrackerPanelProps {
  parlays: TrackedParlay[];
  parlayFeed?: ParlayFeedState;
  localPeerId: string;
  localDisplayName: string;
  onUpsertParlay: (parlay: TrackedParlay) => Promise<void>;
  onRemoveParlay: (parlayId: string) => Promise<void>;
  onStartParlayFeed?: () => Promise<{ ok: boolean; error?: string }>;
  onStopParlayFeed?: () => Promise<void>;
  onRefreshParlayFeed?: () => Promise<void>;
}

const EMPTY_PARLAY_FEED: ParlayFeedState = {
  active: false,
  hostPeerId: null,
  hostDisplayName: null,
  games: [],
  fetchedAtMs: null,
  refreshing: false,
  error: null,
};

interface DraftSlipState {
  title: string;
  sport: ParlaySport;
  isSgp: boolean;
  boostLabel: string;
  oddsText: string;
  wagerStr: string;
  toPayStr: string;
  matchupText: string;
  legs: ParlayLeg[];
  warnings: string[];
}

const SPORT_OPTIONS: Array<{ value: ParlaySport; label: string }> = [
  { value: 'nfl', label: 'NFL' },
  { value: 'nba', label: 'NBA' },
  { value: 'mlb', label: 'MLB' },
  { value: 'nhl', label: 'NHL' },
  { value: 'ncaaf', label: 'NCAAF' },
  { value: 'ncaab', label: 'NCAAB' },
];

const STAT_OPTIONS = Object.entries(PARLAY_STAT_LABELS) as Array<[ParlayStatType, string]>;

/**
 * Prepares a pasted DraftKings dark-mode or light-mode screenshot for high-accuracy
 * Tesseract OCR in RAM: upscales based on width so narrow scrolling screenshots
 * remain crisp (~1100-1600px wide), inverts dark-mode slips linearly, and slices
 * tall scrolling slips (>2200px scaled height) into overlapping 1800px vertical strips.
 */
async function preprocessSlipImageToPngStrips(file: Blob): Promise<Uint8Array[]> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode pasted image'));
      el.src = objectUrl;
    });

    const srcW = Math.max(1, img.naturalWidth || img.width);
    const srcH = Math.max(1, img.naturalHeight || img.height);
    const targetW = Math.min(1600, Math.max(srcW, 1100));
    const scale = Math.min(3, targetW / srcW);
    const w = Math.max(1, Math.round(srcW * scale));
    const totalH = Math.max(1, Math.round(srcH * scale));

    // Sample top slice luminance to detect dark-mode vs light-mode consistently across all strips
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = w;
    probeCanvas.height = Math.min(totalH, 800);
    const probeCtx = probeCanvas.getContext('2d');
    if (!probeCtx) throw new Error('Canvas 2D unavailable');
    probeCtx.drawImage(
      img,
      0,
      0,
      srcW,
      Math.min(srcH, Math.round(probeCanvas.height / scale)),
      0,
      0,
      w,
      probeCanvas.height
    );
    const probeData = probeCtx.getImageData(0, 0, w, probeCanvas.height).data;
    let lumSum = 0;
    let sampleCount = 0;
    for (let i = 0; i < probeData.length; i += 64) {
      lumSum += 0.299 * probeData[i]! + 0.587 * probeData[i + 1]! + 0.114 * probeData[i + 2]!;
      sampleCount++;
    }
    const isDarkMode = sampleCount > 0 && lumSum / sampleCount < 128;

    const strips: Uint8Array[] = [];
    const stripHeight = totalH <= 2200 ? totalH : 1800;
    const overlap = totalH <= 2200 ? 0 : 180;
    const step = Math.max(1, stripHeight - overlap);
    const maxStrips = 12;

    const tileCanvas = document.createElement('canvas');
    tileCanvas.width = w;
    const tileCtx = tileCanvas.getContext('2d');
    if (!tileCtx) throw new Error('Canvas 2D unavailable');

    for (let y = 0; y < totalH && strips.length < maxStrips; y += step) {
      const h = Math.min(stripHeight, totalH - y);
      if (h < 40 && strips.length > 0) break;
      tileCanvas.height = h;
      const sy = y / scale;
      const sh = h / scale;
      tileCtx.clearRect(0, 0, w, h);
      tileCtx.drawImage(img, 0, sy, srcW, sh, 0, 0, w, h);

      const imgData = tileCtx.getImageData(0, 0, w, h);
      const data = imgData.data;
      for (let i = 0; i < data.length; i += 4) {
        const lum = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
        const out = isDarkMode
          ? Math.max(0, Math.min(255, Math.round(255 - lum)))
          : Math.max(0, Math.min(255, Math.round(lum)));
        data[i] = out;
        data[i + 1] = out;
        data[i + 2] = out;
      }
      tileCtx.putImageData(imgData, 0, 0);

      const pngBlob = await new Promise<Blob>((resolve, reject) => {
        tileCanvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Failed to encode OCR PNG'));
        }, 'image/png');
      });
      strips.push(new Uint8Array(await pngBlob.arrayBuffer()));
      if (y + h >= totalH) break;
    }

    return strips;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function parseMatchupInput(raw: string): [string, string] | undefined {
  const parts = raw
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((p) => p.length >= 2 && p.length <= 4);
  if (parts.length >= 2) {
    return [parts[0]!, parts[1]!];
  }
  return undefined;
}

function formatLegHeadline(leg: ParlayLeg): string {
  if (leg.statType === 'moneyline') {
    return `${leg.teamAbbr ?? 'Team'} Moneyline`;
  }
  if (leg.statType === 'spread') {
    const sign = leg.target >= 0 ? '+' : '';
    return `${leg.teamAbbr ?? 'Team'} ${sign}${leg.target}`;
  }
  if (leg.statType === 'total_over') {
    return `Game Total Over ${leg.target}`;
  }
  if (leg.statType === 'total_under') {
    return `Game Total Under ${leg.target}`;
  }
  const name = leg.playerName || 'Player';
  const statLabel = PARLAY_STAT_LABELS[leg.statType];
  if (leg.statType === 'anytime_td' && leg.target === 1) {
    return `${name} · Anytime TD`;
  }
  const prefix = leg.direction === 'under' ? `Under ${leg.target}` : `${leg.target}+`;
  return `${name} · ${prefix} ${statLabel}`;
}

function statusBadgeStyle(status: LegLiveStatus): {
  label: string;
  color: string;
  bg: string;
} {
  switch (status) {
    case 'cashed':
      return { label: 'CASHED', color: '#4ade80', bg: 'rgba(35, 165, 90, 0.2)' };
    case 'push':
      return { label: 'PUSH', color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.16)' };
    case 'live_hitting':
      return { label: 'HITTING', color: '#34d399', bg: 'rgba(16, 185, 129, 0.18)' };
    case 'live_sweating':
      return { label: 'SWEAT', color: '#fbbf24', bg: 'rgba(240, 178, 50, 0.18)' };
    case 'busted':
      return { label: 'BUSTED', color: '#f87171', bg: 'rgba(229, 72, 77, 0.2)' };
    default:
      return { label: 'PRE', color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.12)' };
  }
}

export const ParlayTrackerPanel: React.FC<ParlayTrackerPanelProps> = ({
  parlays,
  parlayFeed = EMPTY_PARLAY_FEED,
  localPeerId,
  localDisplayName,
  onUpsertParlay,
  onRemoveParlay,
  onStartParlayFeed,
  onStopParlayFeed,
  onRefreshParlayFeed,
}) => {
  const [draftSlip, setDraftSlip] = useState<DraftSlipState | null>(null);
  const [rawSlipInput, setRawSlipInput] = useState('');
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrProgressLabel, setOcrProgressLabel] = useState<string | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [feedActionError, setFeedActionError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const toggleParlayCollapsed = (parlayId: string) => {
    setCollapsedIds((prev) => ({ ...prev, [parlayId]: !prev[parlayId] }));
  };

  const allCollapsed = parlays.length > 0 && parlays.every((p) => Boolean(collapsedIds[p.id]));
  const isFeedHost = parlayFeed.active && parlayFeed.hostPeerId === localPeerId;
  const liveGames = parlayFeed.games;
  const lastFetchedAtMs = parlayFeed.fetchedAtMs;
  const refreshing = parlayFeed.refreshing;
  const feedError = feedActionError ?? parlayFeed.error;

  useEffect(() => {
    if (!lastFetchedAtMs) return;
    setNowMs(Date.now());
    const t = window.setInterval(() => setNowMs(Date.now()), 5_000);
    return () => window.clearInterval(t);
  }, [lastFetchedAtMs]);

  const openParsedTextIntoDraft = useCallback((text: string) => {
    const parsed = parseDraftKingsSlipText(text);
    setDraftSlip({
      title: parsed.title,
      sport: parsed.sport,
      isSgp: parsed.isSgp,
      boostLabel: parsed.boostLabel ?? '',
      oddsText: parsed.oddsText ?? '',
      wagerStr: parsed.wagerUsd !== undefined ? String(parsed.wagerUsd) : '',
      toPayStr: parsed.toPayUsd !== undefined ? String(parsed.toPayUsd) : '',
      matchupText: parsed.matchupTeams ? `${parsed.matchupTeams[0]} @ ${parsed.matchupTeams[1]}` : '',
      legs: parsed.legs,
      warnings: parsed.warnings,
    });
  }, []);

  const handleImageFile = useCallback(
    async (file: File) => {
      setOcrError(null);
      setOcrBusy(true);
      setOcrProgressLabel(null);
      try {
        if (!window.nullmeshAPI?.parlayOcrImage) {
          throw new Error('Screenshot OCR is available in the desktop app.');
        }
        const strips = await preprocessSlipImageToPngStrips(file);
        const texts: string[] = [];
        for (let idx = 0; idx < strips.length; idx++) {
          if (strips.length > 1) {
            setOcrProgressLabel(`Reading Slip (${idx + 1}/${strips.length})...`);
          }
          const ocrRes = await window.nullmeshAPI.parlayOcrImage(strips[idx]!);
          if (!ocrRes.ok) {
            throw new Error(ocrRes.error || 'OCR recognition failed');
          }
          if (ocrRes.text.trim()) {
            texts.push(ocrRes.text.trim());
          }
        }
        const combinedText = texts.join('\n');
        setRawSlipInput(combinedText);
        openParsedTextIntoDraft(combinedText);
      } catch (err) {
        setOcrError(err instanceof Error ? err.message : String(err));
      } finally {
        setOcrBusy(false);
        setOcrProgressLabel(null);
      }
    },
    [openParsedTextIntoDraft]
  );

  // Listen for Ctrl+V screenshots anywhere while Parlays tab is open
  useEffect(() => {
    const onPaste = (ev: ClipboardEvent) => {
      const items = ev.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            ev.preventDefault();
            void handleImageFile(file);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleImageFile]);

  const openBlankManualDraft = () => {
    setOcrError(null);
    setDraftSlip({
      title: 'Squad Parlay',
      sport: 'nfl',
      isSgp: false,
      boostLabel: '',
      oddsText: '+400',
      wagerStr: '10',
      toPayStr: '50',
      matchupText: '',
      legs: [
        {
          id: 'leg-1',
          sport: 'nfl',
          playerName: '',
          statType: 'passing_yards',
          target: 250,
          direction: 'over',
        },
      ],
      warnings: [],
    });
  };

  const handleSaveDraft = async () => {
    if (!draftSlip || draftSlip.legs.length === 0) return;
    const matchup = parseMatchupInput(draftSlip.matchupText);
    const parlayId = `parlay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const normalizedLegs: ParlayLeg[] = draftSlip.legs.map((leg, i) => ({
      ...leg,
      id: `${parlayId}-L${i + 1}`,
      sport: leg.sport || draftSlip.sport,
      playerName: leg.playerName?.trim() || undefined,
      teamAbbr: leg.teamAbbr?.trim().toUpperCase() || undefined,
      matchupTeams: leg.matchupTeams ?? matchup,
    }));

    const wager = Number(draftSlip.wagerStr);
    const toPay = Number(draftSlip.toPayStr);

    const tracked: TrackedParlay = {
      id: parlayId,
      ownerPeerId: localPeerId || 'local',
      ownerName: localDisplayName || 'You',
      title: draftSlip.title.trim() || `${normalizedLegs.length} Pick Parlay`,
      sport: draftSlip.sport,
      isSgp: draftSlip.isSgp || undefined,
      boostLabel: draftSlip.boostLabel.trim() || undefined,
      oddsText: draftSlip.oddsText.trim() || undefined,
      wagerUsd: Number.isFinite(wager) && wager > 0 ? wager : undefined,
      toPayUsd: Number.isFinite(toPay) && toPay > 0 ? toPay : undefined,
      matchupTeams: matchup,
      legs: normalizedLegs,
      createdAtMs: Date.now(),
    };

    await onUpsertParlay(tracked);
    setDraftSlip(null);
    setRawSlipInput('');
  };

  const ageSec = lastFetchedAtMs ? Math.max(0, Math.round((nowMs - lastFetchedAtMs) / 1000)) : null;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: '10px 12px',
        overflowY: 'auto',
        flex: 1,
        minHeight: 0,
      }}
    >
      {/* Top Intake Bar */}
      <div
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes('Files')) {
            e.preventDefault();
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          const img = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith('image/'));
          if (img) void handleImageFile(img);
        }}
        style={{
          padding: '10px 11px',
          borderRadius: 10,
          border: '1px dashed rgba(13, 226, 247, 0.35)',
          background: 'rgba(13, 226, 247, 0.05)',
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700 }}>
            <Camera size={14} color="var(--cyan)" />
            <span>Paste DraftKings Slip (Ctrl+V)</span>
          </div>
          {parlays.length > 1 && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '3px 7px', fontSize: 10.5 }}
              onClick={() => {
                const nextState = !allCollapsed;
                const updated: Record<string, boolean> = {};
                for (const p of parlays) {
                  updated[p.id] = nextState;
                }
                setCollapsedIds(updated);
              }}
              title={allCollapsed ? 'Expand all parlays' : 'Collapse all parlays'}
            >
              {allCollapsed ? 'Expand All' : 'Collapse All'}
            </button>
          )}
        </div>

        {/* Single-Host Live Score Relay Controls */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            flexWrap: 'wrap',
            padding: '6px 8px',
            borderRadius: 7,
            background: 'rgba(15, 23, 42, 0.55)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          {!parlayFeed.active ? (
            <>
              <span style={{ fontSize: 10.5, color: 'var(--text-muted)', flex: '1 1 160px', lineHeight: 1.3 }}>
                No live feed active — 1 person clicks <strong>Host Live Scores</strong> to relay ESPN stats over E2EE (other peers never contact ESPN).
              </span>
              {onStartParlayFeed && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '4px 8px', fontSize: 11 }}
                  onClick={() => {
                    setFeedActionError(null);
                    void onStartParlayFeed().then((res) => {
                      if (!res.ok && res.error) setFeedActionError(res.error);
                    });
                  }}
                  title="Only your PC will fetch public ESPN boxscores and relay them to the room over E2EE"
                >
                  <Radio size={11} />
                  Host Live Scores
                </button>
              )}
            </>
          ) : (
            <>
              <span
                className={`pill ${isFeedHost ? 'pill-green' : 'pill-cyan'}`}
                style={{ fontSize: 10.5 }}
                title={
                  isFeedHost
                    ? 'Only your PC polls ESPN and relays filtered scores to peers'
                    : `${parlayFeed.hostDisplayName ?? 'Host'} polls ESPN and relays scores to you over E2EE`
                }
              >
                <Radio size={10} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                {isFeedHost
                  ? 'Hosting Feed (You)'
                  : `Relayed by ${parlayFeed.hostDisplayName ?? 'Host'}`}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                {onRefreshParlayFeed && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ padding: '3px 8px', fontSize: 11 }}
                    onClick={() => void onRefreshParlayFeed()}
                    disabled={refreshing}
                    title={
                      isFeedHost
                        ? 'Refresh live ESPN boxscores'
                        : 'Ask feed host to refresh live scores over E2EE'
                    }
                  >
                    <RefreshCw size={11} className={refreshing ? 'spin' : undefined} />
                    <span>{ageSec !== null ? `${ageSec}s ago` : 'Live'}</span>
                  </button>
                )}
                {isFeedHost && onStopParlayFeed && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ padding: '3px 7px', fontSize: 10.5 }}
                    onClick={() => {
                      setFeedActionError(null);
                      void onStopParlayFeed();
                    }}
                    title="Stop hosting live ESPN score relay"
                  >
                    <Square size={10} />
                    Stop
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.35 }}>
          Snip your slip (`Win+Shift+S`), then press <strong>Ctrl+V</strong> here. Offline OCR runs
          100% locally in RAM and syncs live boxscore progress to the room.
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleImageFile(file);
            e.target.value = '';
          }}
        />

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-primary"
            style={{ flex: 1, padding: '6px 8px', fontSize: 11.5 }}
            disabled={ocrBusy}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={12} />
            {ocrBusy ? (ocrProgressLabel ?? 'Reading Slip (OCR)...') : 'Upload Slip Image'}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: '6px 8px', fontSize: 11.5 }}
            onClick={openBlankManualDraft}
          >
            <Plus size={12} />
            Manual
          </button>
        </div>

        {!draftSlip && (
          <div style={{ display: 'flex', gap: 5 }}>
            <input
              className="text-input"
              style={{ flex: 1, fontSize: 11, padding: '5px 8px' }}
              placeholder="Or paste raw slip text here..."
              value={rawSlipInput}
              onChange={(e) => setRawSlipInput(e.target.value)}
            />
            {rawSlipInput.trim() && (
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: '5px 8px', fontSize: 11 }}
                onClick={() => openParsedTextIntoDraft(rawSlipInput)}
              >
                <ClipboardPaste size={11} />
                Parse
              </button>
            )}
          </div>
        )}

        {ocrError && (
          <div style={{ fontSize: 11, color: '#f87171', lineHeight: 1.35 }}>{ocrError}</div>
        )}
        {feedError && (
          <div style={{ fontSize: 11, color: '#fbbf24', lineHeight: 1.35 }}>Feed: {feedError}</div>
        )}
      </div>

      {/* Editable Parsed Slip Draft */}
      {draftSlip && (
        <div
          style={{
            padding: 10,
            borderRadius: 10,
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-strong)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <strong style={{ fontSize: 12, color: 'var(--cyan)' }}>
              Review Slip ({draftSlip.legs.length} Legs)
            </strong>
            <button
              type="button"
              onClick={() => setDraftSlip(null)}
              style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}
              title="Cancel"
            >
              <X size={14} />
            </button>
          </div>

          {draftSlip.warnings.map((w, i) => (
            <div key={i} style={{ fontSize: 11, color: '#fbbf24' }}>
              {w}
            </div>
          ))}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 82px', gap: 6 }}>
            <input
              className="text-input"
              style={{ fontSize: 11.5, padding: '5px 7px' }}
              placeholder="Parlay Title"
              value={draftSlip.title}
              onChange={(e) => setDraftSlip({ ...draftSlip, title: e.target.value })}
            />
            <select
              className="select-input"
              style={{ fontSize: 11.5, padding: '5px 6px' }}
              value={draftSlip.sport}
              onChange={(e) =>
                setDraftSlip({ ...draftSlip, sport: e.target.value as ParlaySport })
              }
            >
              {SPORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 5 }}>
            <input
              className="text-input"
              style={{ fontSize: 11, padding: '4px 6px' }}
              placeholder="Matchup (BUF @ GB)"
              value={draftSlip.matchupText}
              onChange={(e) => setDraftSlip({ ...draftSlip, matchupText: e.target.value })}
            />
            <input
              className="text-input"
              style={{ fontSize: 11, padding: '4px 6px' }}
              placeholder="Odds (+4420)"
              value={draftSlip.oddsText}
              onChange={(e) => setDraftSlip({ ...draftSlip, oddsText: e.target.value })}
            />
            <input
              className="text-input"
              style={{ fontSize: 11, padding: '4px 6px' }}
              placeholder="Wager $"
              value={draftSlip.wagerStr}
              onChange={(e) => setDraftSlip({ ...draftSlip, wagerStr: e.target.value })}
            />
            <input
              className="text-input"
              style={{ fontSize: 11, padding: '4px 6px' }}
              placeholder="Pay $"
              value={draftSlip.toPayStr}
              onChange={(e) => setDraftSlip({ ...draftSlip, toPayStr: e.target.value })}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 240, overflowY: 'auto' }}>
            {draftSlip.legs.map((leg, idx) => {
              const isGameLine =
                leg.statType === 'moneyline' ||
                leg.statType === 'spread' ||
                leg.statType === 'total_over' ||
                leg.statType === 'total_under';
              return (
                <div
                  key={leg.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 112px 54px 20px',
                    gap: 4,
                    alignItems: 'center',
                    background: 'var(--bg-panel)',
                    padding: '4px 6px',
                    borderRadius: 6,
                  }}
                >
                  <input
                    className="text-input"
                    style={{ fontSize: 11, padding: '3px 5px' }}
                    placeholder={isGameLine ? 'Team (BUF)' : 'Player Name'}
                    value={isGameLine ? leg.teamAbbr ?? '' : leg.playerName ?? ''}
                    onChange={(e) => {
                      const nextLegs = [...draftSlip.legs];
                      nextLegs[idx] = isGameLine
                        ? { ...leg, teamAbbr: e.target.value }
                        : { ...leg, playerName: e.target.value };
                      setDraftSlip({ ...draftSlip, legs: nextLegs });
                    }}
                  />
                  <select
                    className="select-input"
                    style={{ fontSize: 10.5, padding: '3px 4px' }}
                    value={leg.statType}
                    onChange={(e) => {
                      const nextStat = e.target.value as ParlayStatType;
                      const nextDir: ParlayDirection =
                        nextStat === 'total_under' ? 'under' : leg.direction;
                      const nextLegs = [...draftSlip.legs];
                      nextLegs[idx] = { ...leg, statType: nextStat, direction: nextDir };
                      setDraftSlip({ ...draftSlip, legs: nextLegs });
                    }}
                  >
                    {STAT_OPTIONS.map(([val, lbl]) => (
                      <option key={val} value={val}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                  <input
                    className="text-input"
                    type="number"
                    step="0.5"
                    style={{ fontSize: 11, padding: '3px 4px' }}
                    value={leg.target}
                    onChange={(e) => {
                      const nextLegs = [...draftSlip.legs];
                      nextLegs[idx] = { ...leg, target: Number(e.target.value) || 0 };
                      setDraftSlip({ ...draftSlip, legs: nextLegs });
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setDraftSlip({
                        ...draftSlip,
                        legs: draftSlip.legs.filter((_, i) => i !== idx),
                      });
                    }}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--text-muted)',
                      cursor: 'pointer',
                      padding: 0,
                    }}
                    title="Remove leg"
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ fontSize: 11, padding: '5px 8px' }}
              onClick={() => {
                setDraftSlip({
                  ...draftSlip,
                  legs: [
                    ...draftSlip.legs,
                    {
                      id: `leg-${Date.now()}-${draftSlip.legs.length + 1}`,
                      sport: draftSlip.sport,
                      playerName: '',
                      statType: draftSlip.sport === 'nba' ? 'points' : 'receiving_yards',
                      target: 20,
                      direction: 'over',
                    },
                  ],
                });
              }}
            >
              <Plus size={11} />
              Add Leg
            </button>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1, fontSize: 11.5, padding: '6px 10px' }}
              disabled={draftSlip.legs.length === 0}
              onClick={() => void handleSaveDraft()}
            >
              Track &amp; Share to Room
            </button>
          </div>
        </div>
      )}

      {/* Tracked Room Parlays */}
      {parlays.length === 0 && !draftSlip ? (
        <div
          style={{
            margin: 'auto 0',
            padding: 18,
            textAlign: 'center',
            color: 'var(--text-muted)',
            fontSize: 12,
            lineHeight: 1.5,
          }}
        >
          <Trophy size={24} color="#fbbf24" style={{ marginBottom: 6, opacity: 0.85 }} />
          <div style={{ color: 'var(--text-secondary)', fontWeight: 600, marginBottom: 4 }}>
            Squad Parlay Tracker
          </div>
          <div>
            Paste a DraftKings screenshot (`Ctrl+V`) or build a slip to track every leg live with
            the room. Everything stays strictly in RAM.
          </div>
        </div>
      ) : (
        parlays.map((parlay) => {
          const evalRes = evaluateParlay(parlay, liveGames);
          const overallBadge = statusBadgeStyle(evalRes.overallStatus);
          const canDelete = parlay.ownerPeerId === localPeerId || parlay.ownerPeerId === 'local';
          const isCollapsed = Boolean(collapsedIds[parlay.id]);

          return (
            <div
              key={parlay.id}
              style={{
                borderRadius: 10,
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                padding: '9px 10px',
                display: 'flex',
                flexDirection: 'column',
                gap: isCollapsed ? 0 : 7,
              }}
            >
              <div
                onClick={() => toggleParlayCollapsed(parlay.id)}
                title={isCollapsed ? 'Click to expand legs' : 'Click to collapse legs'}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: 6,
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 5, minWidth: 0 }}>
                  <button
                    type="button"
                    aria-expanded={!isCollapsed}
                    aria-label={isCollapsed ? 'Expand parlay' : 'Collapse parlay'}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleParlayCollapsed(parlay.id);
                    }}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--text-secondary)',
                      cursor: 'pointer',
                      padding: 1,
                      marginTop: 1,
                      display: 'inline-flex',
                      flexShrink: 0,
                    }}
                  >
                    {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                  </button>
                  <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        padding: '1px 5px',
                        borderRadius: 4,
                        background: 'rgba(13, 226, 247, 0.14)',
                        color: 'var(--cyan)',
                      }}
                    >
                      {parlay.sport.toUpperCase()}
                    </span>
                    <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>
                      {parlay.title}
                    </strong>
                    {parlay.oddsText && (
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          color: '#c084fc',
                          background: 'rgba(184, 69, 245, 0.16)',
                          padding: '1px 6px',
                          borderRadius: 4,
                        }}
                      >
                        {parlay.oddsText}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                    {parlay.ownerName}
                    {parlay.wagerUsd !== undefined && parlay.toPayUsd !== undefined
                      ? ` · $${parlay.wagerUsd.toFixed(2)} → $${parlay.toPayUsd.toFixed(2)}`
                      : ''}
                    {parlay.matchupTeams ? ` · ${parlay.matchupTeams[0]} @ ${parlay.matchupTeams[1]}` : ''}
                  </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      padding: '2px 6px',
                      borderRadius: 999,
                      color: overallBadge.color,
                      background: overallBadge.bg,
                    }}
                  >
                    {evalRes.cashedCount}/{evalRes.totalLegs} HIT
                  </span>
                  {canDelete && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onRemoveParlay(parlay.id);
                      }}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: 'var(--text-muted)',
                        cursor: 'pointer',
                        padding: 2,
                      }}
                      title="Remove parlay from room"
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              </div>

              {!isCollapsed && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {parlay.legs.map((leg, i) => {
                  const legEval = evalRes.legs[i]!;
                  const badge = statusBadgeStyle(legEval.status);
                  const pct = Math.round(legEval.progressRatio * 100);
                  return (
                    <div
                      key={leg.id}
                      style={{
                        background: 'rgba(255, 255, 255, 0.025)',
                        borderRadius: 7,
                        padding: '5px 7px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            color:
                              legEval.status === 'busted'
                                ? '#fca5a5'
                                : legEval.status === 'cashed'
                                  ? '#86efac'
                                  : 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={formatLegHeadline(leg)}
                        >
                          {legEval.status === 'cashed' && (
                            <CheckCircle2
                              size={11}
                              color="#4ade80"
                              style={{ marginRight: 4, verticalAlign: 'middle' }}
                            />
                          )}
                          {legEval.status === 'busted' && (
                            <XCircle
                              size={11}
                              color="#f87171"
                              style={{ marginRight: 4, verticalAlign: 'middle' }}
                            />
                          )}
                          {formatLegHeadline(leg)}
                        </span>
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            padding: '1px 5px',
                            borderRadius: 4,
                            color: badge.color,
                            background: badge.bg,
                            flexShrink: 0,
                          }}
                        >
                          {badge.label}
                        </span>
                      </div>

                      <div
                        style={{
                          height: 4,
                          borderRadius: 999,
                          background: 'rgba(255, 255, 255, 0.08)',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            height: '100%',
                            width: `${pct}%`,
                            background: badge.color,
                            transition: 'width 0.35s ease',
                          }}
                        />
                      </div>

                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                        {legEval.detailText}
                      </div>
                    </div>
                  );
                })}
              </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
};
