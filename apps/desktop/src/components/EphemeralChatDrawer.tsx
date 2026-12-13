import React, { useEffect, useRef, useState } from 'react';
import { Send, Trash2, Download, Shield } from 'lucide-react';
import type { EphemeralChatView } from '@nullmesh/core';

interface EphemeralChatDrawerProps {
  messages: EphemeralChatView[];
  capacity: number;
  musicBotActive?: boolean;
  onSendMessage: (text: string) => Promise<void>;
  onWipeChat: () => void;
  onExportOneOff: (format: 'txt' | 'json') => Promise<void>;
}

export const EphemeralChatDrawer: React.FC<EphemeralChatDrawerProps> = ({
  messages,
  capacity,
  musicBotActive = false,
  onSendMessage,
  onWipeChat,
  onExportOneOff,
}) => {
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages.length]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    const text = draft;
    setDraft('');
    await onSendMessage(text);
  };

  return (
    <aside className="chat-drawer">
      <div className="chat-header">
        <div>
          <div style={{ fontWeight: 700, fontSize: 13.5 }}>Ephemeral E2EE Chat</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            RAM Ring: {messages.length} / {capacity} slots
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
            <div>{msg.text}</div>
          </div>
        ))}
      </div>

      <form className="chat-footer" onSubmit={(e) => void handleSubmit(e)}>
        {musicBotActive && (
          <div style={{ fontSize: 10.5, color: 'var(--cyan)', marginBottom: 4 }}>
            Bot commands: !play · !skip · !pause · !resume · !queue · !help
          </div>
        )}
        <div className="input-row">
          <input
            className="text-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              musicBotActive
                ? 'Message peers or type !play <song>...'
                : 'Message peers (encrypted P2P, zero disk)...'
            }
            maxLength={2000}
          />
          <button type="submit" className="btn btn-primary" disabled={!draft.trim()}>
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
    </aside>
  );
};
