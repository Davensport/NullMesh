import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Send,
  Trash2,
  Download,
  Shield,
  ImagePlus,
  Paperclip,
  FileArchive,
  CheckCircle2,
  HardDrive,
  Cpu,
  X,
  MessageSquare,
  Music,
  Trophy,
} from 'lucide-react';
import {
  formatFileSize,
  type EphemeralChatView,
  type ParlayFeedState,
  type PeerState,
  type TrackedParlay,
} from '@nullmesh/core';
import type { FileTransferView } from '../webrtc/peerMesh.js';
import { ParlayTrackerPanel } from './ParlayTrackerPanel.js';
import {
  doesMessageMentionUser,
  extractMentionQuery,
  tokenizeMentions,
} from '../webrtc/chatMentions.js';

interface EphemeralChatDrawerProps {
  messages: EphemeralChatView[];
  capacity: number;
  peers?: PeerState[];
  localPeerId?: string;
  localDisplayName?: string;
  musicBotActive?: boolean;
  musicBotPaused?: boolean;
  fileTransfers?: FileTransferView[];
  parlays?: TrackedParlay[];
  parlayFeed?: ParlayFeedState;
  onStartMusicBot?: () => void;
  onUpsertParlay?: (parlay: TrackedParlay) => Promise<void>;
  onRemoveParlay?: (parlayId: string) => Promise<void>;
  onStartParlayFeed?: () => Promise<{ ok: boolean; error?: string }>;
  onStopParlayFeed?: () => Promise<void>;
  onRefreshParlayFeed?: () => Promise<void>;
  onSendMessage: (text: string) => Promise<void>;
  onSendImage: (imageDataUrl: string, caption: string) => Promise<void>;
  onOfferFile?: (file: File, caption: string) => Promise<void>;
  onAcceptFile?: (transferId: string, mode: 'ram' | 'disk-stream') => Promise<void>;
  onDeclineFile?: (transferId: string) => void;
  onCancelFile?: (transferId: string) => Promise<void>;
  onSaveRamFile?: (transferId: string) => Promise<void>;
  onWipeRamFile?: (transferId: string) => void;
  onWipeChat: () => void;
  onExportOneOff: (format: 'txt' | 'json') => Promise<void>;
}

async function compressImageFileToDataUrl(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode image'));
      el.src = objectUrl;
    });

    const maxEdge = 1440;
    const scale = Math.min(1, maxEdge / Math.max(img.width || 1, img.height || 1));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(img, 0, 0, width, height);

    for (const [mime, quality] of [
      ['image/webp', 0.82],
      ['image/webp', 0.6],
      ['image/jpeg', 0.72],
      ['image/jpeg', 0.5],
    ] as const) {
      const url = canvas.toDataURL(mime, quality);
      if (url.length <= 1_000_000) {
        return url;
      }
    }
    throw new Error('Image is too large even after compression');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export const EphemeralChatDrawer: React.FC<EphemeralChatDrawerProps> = ({
  messages,
  capacity,
  peers = [],
  localPeerId = '',
  localDisplayName = '',
  musicBotActive = false,
  musicBotPaused = false,
  fileTransfers = [],
  parlays = [],
  parlayFeed,
  onStartMusicBot,
  onUpsertParlay,
  onRemoveParlay,
  onStartParlayFeed,
  onStopParlayFeed,
  onRefreshParlayFeed,
  onSendMessage,
  onSendImage,
  onOfferFile,
  onAcceptFile,
  onDeclineFile,
  onCancelFile,
  onSaveRamFile,
  onWipeRamFile,
  onWipeChat,
  onExportOneOff,
}) => {
  const [activeTab, setActiveTab] = useState<'chat' | 'music' | 'parlays'>('chat');
  const [draft, setDraft] = useState('');
  const [caretIndex, setCaretIndex] = useState(0);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | null>(null);
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const anyFileInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const fileTransferMap = useMemo(() => {
    const map = new Map<string, FileTransferView>();
    for (const ft of fileTransfers) {
      map.set(ft.transferId, ft);
    }
    return map;
  }, [fileTransfers]);

  const chatMessages = useMemo(
    () => messages.filter((m) => (m.channel ?? 'chat') !== 'music'),
    [messages]
  );
  const musicMessages = useMemo(
    () => messages.filter((m) => m.channel === 'music'),
    [messages]
  );

  const [lastSeenChatCount, setLastSeenChatCount] = useState(() => chatMessages.length);
  const [lastSeenMusicCount, setLastSeenMusicCount] = useState(() => musicMessages.length);

  useEffect(() => {
    if (activeTab === 'chat') {
      setLastSeenChatCount(chatMessages.length);
    }
  }, [activeTab, chatMessages.length]);

  useEffect(() => {
    if (activeTab === 'music') {
      setLastSeenMusicCount(musicMessages.length);
    }
  }, [activeTab, musicMessages.length]);

  useEffect(() => {
    if (messages.length === 0) {
      setLastSeenChatCount(0);
      setLastSeenMusicCount(0);
    }
  }, [messages.length]);

  const chatUnread =
    activeTab === 'chat' ? 0 : Math.max(0, chatMessages.length - lastSeenChatCount);
  const musicUnread =
    activeTab === 'music' ? 0 : Math.max(0, musicMessages.length - lastSeenMusicCount);
  const visibleMessages = activeTab === 'music' ? musicMessages : chatMessages;

  const knownMentionNames = useMemo(
    () =>
      Array.from(
        new Set([
          ...peers.map((p) => p.displayName).filter(Boolean),
          ...messages.filter((m) => !m.system && m.senderName).map((m) => m.senderName),
        ])
      ),
    [peers, messages]
  );

  const mentionMatch = useMemo(() => {
    if (activeTab !== 'chat') return null;
    const match = extractMentionQuery(draft, caretIndex);
    if (!match || mentionDismissedAt === match.start) return null;
    return match;
  }, [activeTab, draft, caretIndex, mentionDismissedAt]);

  const mentionCandidates = useMemo(() => {
    if (!mentionMatch) return [];
    const q = mentionMatch.query.toLowerCase();
    const list: Array<{ id: string; label: string; hint: string }> = [
      ...peers
        .slice()
        .sort((a, b) => a.displayName.localeCompare(b.displayName))
        .map((p) => ({
          id: p.peerId,
          label: p.displayName,
          hint: 'Peer in room',
        })),
      { id: 'everyone', label: 'everyone', hint: 'Ping all peers in room' },
      { id: 'here', label: 'here', hint: 'Ping active peers' },
    ];
    return list.filter((item) => item.label.toLowerCase().includes(q));
  }, [mentionMatch, peers]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionMatch?.query, mentionCandidates.length]);

  const applyMentionCandidate = (label: string) => {
    if (!mentionMatch) return;
    const before = draft.slice(0, mentionMatch.start);
    const after = draft.slice(mentionMatch.end);
    const inserted = `@${label} `;
    const nextDraft = `${before}${inserted}${after}`;
    const nextCaret = before.length + inserted.length;
    setDraft(nextDraft);
    setCaretIndex(nextCaret);
    setMentionDismissedAt(null);
    window.requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const quickMentionSender = (senderName: string) => {
    if (!senderName) return;
    const prefix = draft && !/\s$/.test(draft) ? `${draft} ` : draft;
    const nextDraft = `${prefix}@${senderName} `;
    const nextCaret = nextDraft.length;
    setDraft(nextDraft);
    setCaretIndex(nextCaret);
    setMentionDismissedAt(null);
    window.requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [activeTab, visibleMessages.length]);

  useEffect(() => {
    if (!lightboxUrl) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setLightboxUrl(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxUrl]);

  const attachImageFile = async (file: File) => {
    setImageError(null);
    setPendingFile(null);
    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      setPendingImage(dataUrl);
    } catch (err) {
      setImageError(err instanceof Error ? err.message : 'Could not load image');
    }
  };

  const attachAnyFile = (file: File) => {
    setImageError(null);
    setPendingImage(null);
    setPendingFile(file);
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    if (activeTab === 'parlays') return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          void attachImageFile(file);
          return;
        }
      }
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    const imgFile = files.find((f) => f.type.startsWith('image/') && f.size <= 4 * 1024 * 1024);
    if (imgFile) {
      void attachImageFile(imgFile);
      return;
    }
    attachAnyFile(files[0]!);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (activeTab === 'chat' && pendingFile && onOfferFile) {
      const file = pendingFile;
      const caption = draft;
      setPendingFile(null);
      setDraft('');
      setImageError(null);
      await onOfferFile(file, caption);
      return;
    }
    if (activeTab === 'chat' && pendingImage) {
      const img = pendingImage;
      const caption = draft;
      setPendingImage(null);
      setDraft('');
      setImageError(null);
      await onSendImage(img, caption);
      return;
    }
    const trimmed = draft.trim();
    if (!trimmed) return;
    setDraft('');
    const outbound =
      activeTab === 'music' && !trimmed.startsWith('!') ? `!play ${trimmed}` : trimmed;
    await onSendMessage(outbound);
  };

  return (
    <aside
      className={`chat-drawer ${dragOver ? 'drag-over' : ''}`}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      onPaste={handlePaste}
    >
      <div className="chat-header">
        <div>
          <div style={{ fontWeight: 700, fontSize: 13.5 }}>Ephemeral E2EE Chat</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            RAM Ring: {messages.length} / {capacity} · Images &amp; P2P Files
          </div>
        </div>
        <span className="pill pill-green">
          <Shield size={10} style={{ marginRight: 4, verticalAlign: 'middle' }} />
          RAM-Only
        </span>
      </div>

      <div className="chat-tab-bar">
        <button
          type="button"
          className={`chat-tab-btn ${activeTab === 'chat' ? 'active' : ''}`}
          onClick={() => {
            setActiveTab('chat');
            setLastSeenChatCount(chatMessages.length);
          }}
        >
          <MessageSquare size={13} />
          <span>Chat</span>
          {chatUnread > 0 && <span className="chat-tab-badge">{chatUnread}</span>}
        </button>
        <button
          type="button"
          className={`chat-tab-btn ${activeTab === 'music' ? 'active' : ''}`}
          onClick={() => {
            setActiveTab('music');
            setLastSeenMusicCount(musicMessages.length);
          }}
        >
          <Music size={13} />
          <span>Music Bot</span>
          {musicBotActive && (
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: 'var(--green)',
                boxShadow: '0 0 6px var(--green)',
              }}
            />
          )}
          {musicUnread > 0 && <span className="chat-tab-badge">{musicUnread}</span>}
        </button>
        <button
          type="button"
          className={`chat-tab-btn ${activeTab === 'parlays' ? 'active' : ''}`}
          onClick={() => setActiveTab('parlays')}
        >
          <Trophy size={13} />
          <span>Parlays</span>
          {parlays.length > 0 && <span className="chat-tab-badge">{parlays.length}</span>}
        </button>
      </div>

      {activeTab === 'parlays' ? (
        <ParlayTrackerPanel
          parlays={parlays}
          parlayFeed={parlayFeed}
          localPeerId={localPeerId}
          localDisplayName={localDisplayName}
          onUpsertParlay={onUpsertParlay ?? (async () => {})}
          onRemoveParlay={onRemoveParlay ?? (async () => {})}
          onStartParlayFeed={onStartParlayFeed}
          onStopParlayFeed={onStopParlayFeed}
          onRefreshParlayFeed={onRefreshParlayFeed}
        />
      ) : (
        <>
        <div ref={listRef} className="chat-messages">
        {visibleMessages.length === 0 && activeTab === 'music' ? (
          <div
            style={{
              margin: 'auto 0',
              padding: 16,
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: 12,
              lineHeight: 1.5,
            }}
          >
            <Music size={22} color="#38bdf8" style={{ marginBottom: 6, opacity: 0.85 }} />
            <div style={{ color: 'var(--text-secondary)', fontWeight: 600, marginBottom: 4 }}>
              Music Bot Feed
            </div>
            <div>
              All song requests, queues, and bot responses live here so squad chat stays clean. Type
              a song name or YouTube URL below!
            </div>
            {!musicBotActive && onStartMusicBot && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ marginTop: 10, padding: '6px 12px', fontSize: 12 }}
                onClick={onStartMusicBot}
              >
                <Music size={13} />
                Summon Music Bot
              </button>
            )}
          </div>
        ) : (
          visibleMessages.map((msg) => {
            const mentionedMe =
              !msg.system &&
              msg.senderId !== localPeerId &&
              doesMessageMentionUser(msg.text, localDisplayName);
            const canQuickMention = !msg.system && Boolean(msg.senderId) && msg.senderId !== localPeerId;
            return (
              <div
                key={msg.id}
                className={`chat-msg ${msg.system ? 'system' : ''} ${mentionedMe ? 'mention-me' : ''}`}
              >
                <div className="chat-msg-meta">
                  <strong
                    style={canQuickMention ? { cursor: 'pointer' } : undefined}
                    title={canQuickMention ? `Click to @${msg.senderName}` : undefined}
                    onClick={
                      canQuickMention ? () => quickMentionSender(msg.senderName) : undefined
                    }
                  >
                    {msg.senderName}
                  </strong>
                  <span>{new Date(msg.timestampMs).toLocaleTimeString()}</span>
                </div>
                {msg.text && (
                  <div>
                    {tokenizeMentions(msg.text, knownMentionNames, localDisplayName).map((tok, idx) =>
                      tok.isMention ? (
                        <span
                          key={idx}
                          className={`mention-pill ${tok.isSelf ? 'self' : ''}`}
                        >
                          {tok.text}
                        </span>
                      ) : (
                        <React.Fragment key={idx}>{tok.text}</React.Fragment>
                      )
                    )}
                  </div>
                )}
                {msg.imageDataUrl && (
                  <img
                    src={msg.imageDataUrl}
                    alt={msg.text || 'Shared image'}
                    className="chat-image-thumb"
                    onClick={() => setLightboxUrl(msg.imageDataUrl ?? null)}
                    title="Click to zoom (RAM-only)"
                  />
                )}
                {msg.fileTransferId &&
                  (() => {
                    const ft = fileTransferMap.get(msg.fileTransferId);
                    if (!ft) {
                      return (
                        <div className="chat-file-card">
                          <div className="chat-file-status">P2P file session cleared from RAM</div>
                        </div>
                      );
                    }
                    const pct =
                      ft.fileSize > 0
                        ? Math.min(100, Math.round((ft.bytesTransferred / ft.fileSize) * 100))
                        : 100;
                    const speedLabel =
                      ft.speedBytesPerSec > 0 ? `${formatFileSize(ft.speedBytesPerSec)}/s` : '';
                    return (
                      <div className="chat-file-card">
                        <div className="chat-file-header">
                          <FileArchive size={15} style={{ flexShrink: 0, color: 'var(--cyan)' }} />
                          <div className="chat-file-meta">
                            <div className="chat-file-name" title={ft.fileName}>
                              {ft.fileName}
                            </div>
                            <div className="chat-file-size">
                              {formatFileSize(ft.fileSize)} · E2EE P2P
                              {ft.verifiedSha256 && ' · SHA-256 ✓'}
                            </div>
                          </div>
                        </div>

                        {(ft.status === 'transferring' ||
                          ft.status === 'completed-ram' ||
                          ft.status === 'completed-disk' ||
                          ft.status === 'completed-sent') && (
                          <div className="chat-file-progress-wrap">
                            <div className="chat-file-progress">
                              <div
                                className="chat-file-progress-fill"
                                style={{
                                  width: `${
                                    ft.status === 'transferring'
                                      ? pct
                                      : ft.status === 'completed-sent' && ft.activePeerCount === 0
                                        ? 100
                                        : pct
                                  }%`,
                                }}
                              />
                            </div>
                            <div className="chat-file-status">
                              {ft.status === 'transferring'
                                ? `${pct}%${speedLabel ? ` · ${speedLabel}` : ''}${
                                    ft.direction === 'send' && ft.activePeerCount > 0
                                      ? ` · ${ft.activePeerCount} peer${ft.activePeerCount > 1 ? 's' : ''}`
                                      : ''
                                  }`
                                : ft.status === 'completed-disk'
                                  ? `Saved directly (${ft.savedFileName ?? ft.fileName}) · Zero temp files`
                                  : ft.status === 'completed-ram'
                                    ? 'Ready in RAM (zero disk writes)'
                                    : `Sent to ${ft.completedPeerCount} peer${ft.completedPeerCount === 1 ? '' : 's'}`}
                            </div>
                          </div>
                        )}

                        {ft.status === 'offered' && (
                          <div className="chat-file-status">
                            {ft.direction === 'send'
                              ? 'Ready in P2P stream — peers pull directly when accepted'
                              : ft.canReceiveToRam
                                ? 'Choose direct disk stream (no temp files) or RAM-only'
                                : 'File > 250 MB — stream directly to Save file'}
                          </div>
                        )}

                        {(ft.status === 'cancelled' ||
                          ft.status === 'declined' ||
                          ft.status === 'error') && (
                          <div
                            className="chat-file-status"
                            style={ft.status === 'error' ? { color: '#ff8e92' } : undefined}
                          >
                            {ft.errorMessage ??
                              (ft.status === 'declined' ? 'Declined' : 'Transfer cancelled')}
                          </div>
                        )}

                        <div className="chat-file-actions">
                          {ft.direction === 'receive' && ft.status === 'offered' && (
                            <>
                              {ft.canStreamToDisk && onAcceptFile && (
                                <button
                                  type="button"
                                  className="btn btn-primary chat-file-btn"
                                  onClick={() => void onAcceptFile(ft.transferId, 'disk-stream')}
                                  title="Stream decrypted chunks directly to a Save location (supports multi-GB, zero temp files)"
                                >
                                  <HardDrive size={12} />
                                  Save to Disk
                                </button>
                              )}
                              {ft.canReceiveToRam && onAcceptFile && (
                                <button
                                  type="button"
                                  className="btn btn-secondary chat-file-btn"
                                  onClick={() => void onAcceptFile(ft.transferId, 'ram')}
                                  title="Receive strictly into RAM (zero disk writes)"
                                >
                                  <Cpu size={12} />
                                  RAM Only
                                </button>
                              )}
                              {onDeclineFile && (
                                <button
                                  type="button"
                                  className="btn btn-secondary chat-file-btn"
                                  onClick={() => onDeclineFile(ft.transferId)}
                                >
                                  Decline
                                </button>
                              )}
                            </>
                          )}

                          {ft.direction === 'receive' &&
                            ft.status === 'transferring' &&
                            onCancelFile && (
                              <button
                                type="button"
                                className="btn btn-danger chat-file-btn"
                                onClick={() => void onCancelFile(ft.transferId)}
                              >
                                <X size={12} />
                                Cancel
                              </button>
                            )}

                          {ft.direction === 'receive' && ft.status === 'completed-ram' && (
                            <>
                              {onSaveRamFile && (
                                <button
                                  type="button"
                                  className="btn btn-primary chat-file-btn"
                                  onClick={() => void onSaveRamFile(ft.transferId)}
                                >
                                  <Download size={12} />
                                  Save File
                                </button>
                              )}
                              {onWipeRamFile && (
                                <button
                                  type="button"
                                  className="btn btn-danger chat-file-btn"
                                  onClick={() => onWipeRamFile(ft.transferId)}
                                >
                                  <Trash2 size={12} />
                                  Wipe RAM
                                </button>
                              )}
                            </>
                          )}

                          {ft.direction === 'receive' && ft.status === 'completed-disk' && (
                            <span className="chat-file-done-pill">
                              <CheckCircle2 size={12} />
                              Zero-Trace Complete
                            </span>
                          )}

                          {ft.direction === 'send' &&
                            (ft.status === 'offered' ||
                              ft.status === 'transferring' ||
                              ft.status === 'completed-sent') && (
                              <>
                                {ft.canReceiveToRam && onSaveRamFile && (
                                  <button
                                    type="button"
                                    className="btn btn-secondary chat-file-btn"
                                    onClick={() => void onSaveRamFile(ft.transferId)}
                                    title="Save a local copy of this file"
                                  >
                                    <Download size={12} />
                                    Save Copy
                                  </button>
                                )}
                                {onCancelFile && (
                                  <button
                                    type="button"
                                    className="btn btn-secondary chat-file-btn"
                                    onClick={() => void onCancelFile(ft.transferId)}
                                  >
                                    <X size={12} />
                                    Stop Sharing
                                  </button>
                                )}
                              </>
                            )}
                        </div>
                      </div>
                    );
                  })()}
              </div>
            );
          })
        )}
      </div>

      <form className="chat-footer" onSubmit={(e) => void handleSubmit(e)}>
        {activeTab === 'music' && musicBotActive && (
          <div className="music-quick-chips">
            <button
              type="button"
              className="music-chip"
              onClick={() => void onSendMessage('!skip')}
            >
              !skip
            </button>
            <button
              type="button"
              className="music-chip"
              onClick={() => void onSendMessage(musicBotPaused ? '!resume' : '!pause')}
            >
              {musicBotPaused ? '!resume' : '!pause'}
            </button>
            <button
              type="button"
              className="music-chip"
              onClick={() => void onSendMessage('!queue')}
            >
              !queue
            </button>
            <button
              type="button"
              className="music-chip"
              onClick={() => void onSendMessage('!help')}
            >
              !help
            </button>
          </div>
        )}
        {imageError && activeTab === 'chat' && (
          <div style={{ fontSize: 11, color: '#ff8e92', marginBottom: 4 }}>{imageError}</div>
        )}
        {pendingImage && activeTab === 'chat' && (
          <div className="chat-image-preview">
            <img src={pendingImage} alt="Pending attachment" />
            <span style={{ fontSize: 11, color: 'var(--text-secondary)', flex: 1 }}>
              Image ready (RAM-only P2P) — add caption or press Send
            </span>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '3px 6px', fontSize: 11 }}
              onClick={() => setPendingImage(null)}
              title="Remove image"
            >
              <X size={12} />
            </button>
          </div>
        )}
        {pendingFile && activeTab === 'chat' && (
          <div className="chat-image-preview">
            <FileArchive size={18} style={{ flexShrink: 0, color: 'var(--cyan)' }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {pendingFile.name}
              </div>
              <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                {formatFileSize(pendingFile.size)} · Zero-Trace P2P (on-demand)
              </div>
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '3px 6px', fontSize: 11 }}
              onClick={() => setPendingFile(null)}
              title="Remove file"
            >
              <X size={12} />
            </button>
          </div>
        )}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void attachImageFile(file);
          }}
        />
        <input
          ref={anyFileInputRef}
          type="file"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) attachAnyFile(file);
          }}
        />
        <div className="input-row" style={{ position: 'relative' }}>
          {mentionMatch && mentionCandidates.length > 0 && (
            <div className="mention-popover" role="listbox" aria-label="Mention peer">
              {mentionCandidates.map((cand, idx) => (
                <button
                  key={cand.id}
                  type="button"
                  role="option"
                  aria-selected={idx === mentionIndex}
                  className={`mention-option ${idx === mentionIndex ? 'active' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyMentionCandidate(cand.label);
                  }}
                >
                  <span style={{ fontWeight: 700 }}>@{cand.label}</span>
                  <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{cand.hint}</span>
                </button>
              ))}
            </div>
          )}
          {activeTab === 'chat' && (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: '7px 9px' }}
                onClick={() => fileInputRef.current?.click()}
                title="Attach inline image (or Ctrl+V / drag & drop)"
              >
                <ImagePlus size={14} />
              </button>
              {onOfferFile && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '7px 9px' }}
                  onClick={() => anyFileInputRef.current?.click()}
                  title="Send zero-trace P2P file (any size)"
                >
                  <Paperclip size={14} />
                </button>
              )}
            </>
          )}
          <input
            ref={inputRef}
            className="text-input"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setCaretIndex(e.target.selectionStart ?? e.target.value.length);
              setMentionDismissedAt(null);
            }}
            onClick={(e) => {
              setCaretIndex((e.target as HTMLInputElement).selectionStart ?? draft.length);
            }}
            onKeyUp={(e) => {
              setCaretIndex((e.target as HTMLInputElement).selectionStart ?? draft.length);
            }}
            onKeyDown={(e) => {
              if (!mentionMatch || mentionCandidates.length === 0) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setMentionIndex((i) => (i + 1) % mentionCandidates.length);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setMentionIndex(
                  (i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length
                );
              } else if (e.key === 'Tab' || e.key === 'Enter') {
                e.preventDefault();
                const chosen = mentionCandidates[mentionIndex] ?? mentionCandidates[0];
                if (chosen) applyMentionCandidate(chosen.label);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setMentionDismissedAt(mentionMatch.start);
              }
            }}
            placeholder={
              activeTab === 'music'
                ? 'Type song name, YouTube URL, or !command...'
                : pendingFile || pendingImage
                  ? 'Optional caption (@ to ping)...'
                  : 'Message peers (@ to ping), drop file, or Ctrl+V image...'
            }
            maxLength={2000}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!draft.trim() && !(activeTab === 'chat' && (pendingImage || pendingFile))}
          >
            <Send size={14} />
          </button>
        </div>

        <div className="chat-actions">
          <button
            type="button"
            className="btn btn-danger"
            style={{ flex: 1, fontSize: 11, padding: '6px 8px' }}
            onClick={onWipeChat}
          >
            <Trash2 size={12} />
            Wipe RAM Chat
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: 1, fontSize: 11, padding: '6px 8px' }}
            onClick={() => void onExportOneOff('txt')}
            title="Manual one-off export — the ONLY action that writes to disk"
          >
            <Download size={12} />
            One-Off Export
          </button>
        </div>
      </form>
      </>
      )}

      {lightboxUrl && (
        <div className="image-lightbox" onClick={() => setLightboxUrl(null)}>
          <img
            src={lightboxUrl}
            alt="Full size ephemeral image"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </aside>
  );
};
