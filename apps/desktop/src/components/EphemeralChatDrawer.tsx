import React, { useEffect, useRef, useState } from 'react';
import { Send, Trash2, Download, Shield, ImagePlus, X } from 'lucide-react';
import type { EphemeralChatView } from '@nullmesh/core';

interface EphemeralChatDrawerProps {
  messages: EphemeralChatView[];
  capacity: number;
  musicBotActive?: boolean;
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
  onSendMessage,
  onSendImage,
  onWipeChat,
  onExportOneOff,
}) => {
  const [draft, setDraft] = useState('');
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages.length]);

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
    if (pendingImage) {
      const img = pendingImage;
      const caption = draft;
      setPendingImage(null);
      setDraft('');
      setImageError(null);
      await onSendImage(img, caption);
      return;
    }
    if (!draft.trim()) return;
    const text = draft;
    setDraft('');
    await onSendMessage(text);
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

      <div ref={listRef} className="chat-messages">
        {messages.map((msg) => (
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
        ))}
      </div>

      <form className="chat-footer" onSubmit={(e) => void handleSubmit(e)}>
        {musicBotActive && (
          <div style={{ fontSize: 10.5, color: 'var(--cyan)', marginBottom: 4 }}>
            Bot commands: !play · !skip · !pause · !resume · !queue · !remove # · !help
          </div>
        )}
        {imageError && (
          <div style={{ fontSize: 11, color: '#ff8e92', marginBottom: 4 }}>{imageError}</div>
        )}
        {pendingImage && (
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
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: '7px 9px' }}
            onClick={() => fileInputRef.current?.click()}
            title="Attach image (or Ctrl+V / drag & drop)"
          >
            <ImagePlus size={14} />
          </button>
          <input
            className="text-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              pendingImage
                ? 'Optional caption...'
                : musicBotActive
                  ? 'Message, !play <song>, or Ctrl+V image...'
                  : 'Message peers or Ctrl+V image...'
            }
            maxLength={2000}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!draft.trim() && !pendingImage}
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
