import React, { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw, Home } from 'lucide-react';
import { Button } from './ui/Button';

interface Props {
  children: ReactNode;
  fallbackTitle?: string;
  onReset?: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('ErrorBoundary caught an unhandled error:', error, errorInfo);
  }

  private handleReload = () => {
    this.setState({ hasError: false, error: null });
    this.props.onReset?.();
  };

  private handleHardReset = () => {
    // Clear any potential corrupted launch / view states in session storage
    sessionStorage.removeItem('growth_selected_launch_id');
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            padding: '48px 24px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            minHeight: '400px',
            width: '100%',
          }}
        >
          <div
            className="glass-panel"
            style={{
              maxWidth: '560px',
              padding: 'var(--space-7)',
              borderRadius: 'var(--radius-xl)',
              border: '1px solid rgba(244, 63, 94, 0.3)',
              background: 'linear-gradient(135deg, rgba(244, 63, 94, 0.08), rgba(8, 12, 21, 0.9))',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 'var(--space-4)',
            }}
          >
            <div
              style={{
                width: '56px',
                height: '56px',
                borderRadius: 'var(--radius-lg)',
                background: 'rgba(244, 63, 94, 0.15)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--accent-rose)',
              }}
            >
              <AlertTriangle size={28} />
            </div>

            <div>
              <h3 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--white)', margin: 0 }}>
                {this.props.fallbackTitle || 'Ops! Ocorreu uma instabilidade nesta seção'}
              </h3>
              <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)', marginTop: 'var(--space-2)', lineHeight: 1.5 }}>
                {this.state.error?.message || 'Um erro inesperado impediu o carregamento completo deste componente.'}
              </p>
            </div>

            <div style={{ display: 'flex', gap: 'var(--space-3)', marginTop: 'var(--space-2)' }}>
              <Button
                onClick={this.handleReload}
                style={{ display: 'flex' }}
              >
                <RefreshCw size={14} /> Tentar Novamente
              </Button>
              <Button
                onClick={this.handleHardReset}
                variant="primary"
                style={{ display: 'flex' }}
              >
                <Home size={14} /> Recarregar Página
              </Button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
