import { Component, type ReactNode } from 'react';
import Button from './Button';
import EmptyState from './EmptyState';

interface Props {
  /** A change clears the error, so navigating away recovers. */
  resetKey?: string;
  /** Shown instead of the full-screen message. */
  fallback?: ReactNode;
  onError?: () => void;
  children: ReactNode;
}

export default class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onError?.();
  }

  componentDidUpdate(previous: Props) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return (
      <EmptyState message="This screen failed to load.">
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </EmptyState>
    );
  }
}
