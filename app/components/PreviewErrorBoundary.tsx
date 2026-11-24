"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = {
  children: ReactNode;
  fallback?: ReactNode;
};

type State = { failed: boolean };

/** Keeps a pdf.js / react-pdf crash from blanking the whole workspace. */
export class PreviewErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Preview failed", error, info.componentStack);
  }

  render() {
    if (this.state.failed) {
      return (
        this.props.fallback ?? (
          <div className="sg-alert sg-alert-error text-xs">
            Preview unavailable. Reload the page and try again.
          </div>
        )
      );
    }
    return this.props.children;
  }
}
