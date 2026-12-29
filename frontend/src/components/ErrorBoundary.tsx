import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/** Top-level render guard: a crash in any page swaps the content area for a
 * reload card instead of a white screen. The header and navigation stay
 * alive around it, so an installable PWA never dead-ends at a blank tab. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("PieceKeeper render crash:", error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="card">
        <h2>Something went wrong</h2>
        <p className="empty-state">
          This page hit an unexpected error. Reloading usually clears it; if it
          keeps happening, send feedback from the header and mention what you
          were doing.
        </p>
        <button type="button" className="btn" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
