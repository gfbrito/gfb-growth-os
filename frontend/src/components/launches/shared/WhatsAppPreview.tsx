import React from 'react';
import { evaluateSpintax, type ComposerData } from './MessageComposer';
import { CheckCheck, Play, FileText, CheckCircle2, Circle } from 'lucide-react';

interface WhatsAppPreviewProps {
  data: ComposerData;
  senderName?: string;
  groupName?: string;
}

export function WhatsAppPreview({ data, senderName = 'GFB Digital', groupName = 'Grupo VIP' }: WhatsAppPreviewProps) {
  const timeStr = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const previewText = evaluateSpintax(data.type === 'TEXT' ? data.content : data.caption || '');

  return (
    <div
      style={{
        width: '100%',
        maxWidth: '380px',
        borderRadius: 'var(--radius-xl)',
        background: '#0c1317',
        border: '1px solid rgba(255, 255, 255, 0.1)',
        boxShadow: '0 20px 40px rgba(0,0,0,0.5)',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      {/* WhatsApp Chat Header */}
      <div
        style={{
          background: '#202c33',
          padding: '10px 14px',
          display: 'flex',
          alignItems: 'center',
          gap: 'var(--space-3)',
          borderBottom: '1px solid rgba(255,255,255,0.06)',
        }}
      >
        <div
          style={{
            width: '34px',
            height: '34px',
            borderRadius: '50%',
            background: 'linear-gradient(135deg, #25D366, #128C7E)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontWeight: 800,
            fontSize: 'var(--fs-base)',
            color: 'var(--white)',
          }}
        >
          {groupName.substring(0, 2).toUpperCase()}
        </div>
        <div style={{ flex: 1, overflow: 'hidden' }}>
          <div style={{ fontSize: 'var(--fs-base)', fontWeight: 600, color: '#e9edef', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {groupName}
          </div>
          <div style={{ fontSize: 'var(--fs-xs)', color: '#8696a0' }}>mensagens criptografadas</div>
        </div>
      </div>

      {/* Chat Body Wallpaper */}
      <div
        style={{
          background: '#0b141a',
          backgroundImage: 'radial-gradient(rgba(255,255,255,0.03) 1px, transparent 0)',
          backgroundSize: '16px 16px',
          padding: 'var(--space-4) var(--space-3)',
          minHeight: '260px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'flex-end',
          gap: 'var(--space-3)',
        }}
      >
        {/* Outgoing Message Bubble */}
        <div
          style={{
            alignSelf: 'flex-end',
            maxWidth: '88%',
            background: '#005c4b',
            color: '#e9edef',
            borderRadius: '10px 0 10px 10px',
            padding: '8px 10px 6px 10px',
            position: 'relative',
            fontSize: 'var(--fs-base)',
            lineHeight: 1.4,
            boxShadow: '0 1px 2px rgba(0,0,0,0.3)',
          }}
        >
          {/* Sender in group */}
          <div style={{ fontSize: 'var(--fs-xs)', fontWeight: 700, color: '#53bdeb', marginBottom: 'var(--space-1)' }}>
            {senderName}
          </div>

          {/* Render based on type */}
          {data.type === 'IMAGE' && (
            <div style={{ marginBottom: '6px', borderRadius: 'var(--radius-sm)', overflow: 'hidden', background: '#092d25', maxHeight: '180px' }}>
              {data.mediaUrl ? (
                <img src={data.mediaUrl} alt="" style={{ width: '100%', display: 'block', objectFit: 'cover' }} />
              ) : (
                <div style={{ padding: '36px 0', textAlign: 'center', color: '#8696a0', fontSize: 'var(--fs-sm)' }}>
                  [Foto / Imagem PNG]
                </div>
              )}
            </div>
          )}

          {data.type === 'VIDEO' && (
            <div
              style={{
                marginBottom: '6px',
                borderRadius: 'var(--radius-sm)',
                background: '#092d25',
                height: '140px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                position: 'relative',
              }}
            >
              <div style={{ width: '40px', height: '40px', borderRadius: '50%', background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Play size={20} fill="#fff" color="#fff" />
              </div>
            </div>
          )}

          {data.type === 'AUDIO' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', padding: '6px 0', marginBottom: 'var(--space-1)' }}>
              <div style={{ width: '32px', height: '32px', borderRadius: '50%', background: '#25D366', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Play size={14} fill="#000" color="#000" />
              </div>
              <div style={{ flex: 1, height: '4px', background: 'rgba(255,255,255,0.2)', borderRadius: '2px' }}>
                <div style={{ width: '35%', height: '100%', background: '#25D366', borderRadius: '2px' }} />
              </div>
              <span style={{ fontSize: 'var(--fs-xs)', color: '#8696a0' }}>0:42</span>
            </div>
          )}

          {data.type === 'DOCUMENT' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', background: 'rgba(0,0,0,0.15)', padding: 'var(--space-2)', borderRadius: 'var(--radius-sm)', marginBottom: '6px' }}>
              <FileText size={20} color="#25D366" />
              <div style={{ flex: 1, overflow: 'hidden' }}>
                <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  documento-exclusivo.pdf
                </div>
                <div style={{ fontSize: 'var(--fs-xs)', color: '#8696a0' }}>1.4 MB · PDF</div>
              </div>
            </div>
          )}

          {data.type === 'POLL' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', marginBottom: '6px' }}>
              <div style={{ fontWeight: 700, fontSize: 'var(--fs-base)', marginBottom: '2px' }}>
                {data.content || 'Pergunta da enquete'}
              </div>
              <div style={{ fontSize: 'var(--fs-xs)', color: '#8696a0', marginBottom: 'var(--space-1)' }}>Selecione uma opção</div>
              {(data.pollOptions || []).map((opt, i) => (
                <div
                  key={i}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--space-2)',
                    background: 'rgba(255,255,255,0.06)',
                    padding: '6px 10px',
                    borderRadius: 'var(--radius-sm)',
                    fontSize: 'var(--fs-sm)',
                  }}
                >
                  <Circle size={14} color="#8696a0" />
                  <span>{opt}</span>
                </div>
              ))}
            </div>
          )}

          {/* Text body if present */}
          {data.type !== 'POLL' && previewText && (
            <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 'var(--fs-base)' }}>
              {previewText}
            </div>
          )}

          {/* Timestamp and Double Checkmark */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 'var(--space-1)',
              fontSize: 'var(--fs-xs)',
              color: '#8696a0',
              marginTop: 'var(--space-1)',
            }}
          >
            <span>{timeStr}</span>
            <CheckCheck size={14} color="#53bdeb" />
          </div>
        </div>
      </div>
    </div>
  );
}
