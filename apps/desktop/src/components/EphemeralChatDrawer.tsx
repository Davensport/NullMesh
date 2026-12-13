import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Send,
  Trash2,
  Download,
  Shield,
  ImagePlus,
  X,
  MessageSquare,
  Music,
} from 'lucide-react';
import type { EphemeralChatView } from '@nullmesh/core';

interface EphemeralChatDrawerProps {
  messages: EphemeralChatView[];
  capacity: number;
  musicBotActive?: boolean;
  musicBotPaused?: boolean;
  onStartMusicBot?: () => void;
  onSendMessage: (text: string) => Promise<void>;
  onSendImage: (imageDataUrl: string, caption: string) => Promise<void>;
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
  musicBotActive = false,
  musicBotPaused = false,
  onStartMusicBot,
  onSendMessage,
  onSendImage,
  onWipeChat,
  onExportOneOff,
}) => {
  const [activeTab, setActiveTab] = useState<'chat' | 'music'>('chat');
  const [draft, setDraft] = useState('');
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      setPendingImage(dataUrl);
    } catch (err) {
      setImageError(err instanceof Error ? err.message : 'Could not load image');
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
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
    const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith('image/'));
    if (file) {
      void attachImageFile(file);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
            RAM Ring: {messages.length} / {capacity} slots · Ctrl+V images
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
      </div>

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
          visibleMessages.map((msg) => (
            <div key={msg.id} className={`chat-msg ${msg.system ? 'system' : ''}`}>
              <div className="chat-msg-meta">
                <strong>{msg.senderName}</strong>
                <span>{new Date(msg.timestampMs).toLocaleTimeString()}</span>
              </div>
              {msg.text && <div>{msg.text}</div>}
              {msg.imageDataUrl && (
                <img
                  src={msg.imageDataUrl}
                  alt={msg.text || 'Shared image'}
                  className="chat-image-thumb"
                  onClick={() => setLightboxUrl(msg.imageDataUrl ?? null)}
                  title="Click to zoom (RAM-only)"
                />
              )}
            </div>
          ))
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
        <div className="input-row">
          {activeTab === 'chat' && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '7px 9px' }}
              onClick={() => fileInputRef.current?.click()}
              title="Attach image (or Ctrl+V / drag & drop)"
            >
              <ImagePlus size={14} />
            </button>
          )}
          <input
            className="text-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              activeTab === 'music'
                ? 'Type song name, YouTube URL, or !command...'
                : pendingImage
                  ? 'Optional caption...'
                  : 'Message peers or Ctrl+V image...'
            }
            maxLength={2000}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!draft.trim() && !(activeTab === 'chat' && pendingImage)}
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
