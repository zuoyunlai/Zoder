import { Component, type ErrorInfo, type ReactNode } from "react";
import { logError } from "../log";

interface ExtensionBoundaryProps {
  extensionId: string;
  children: ReactNode;
}

interface ExtensionBoundaryState {
  failed: boolean;
}

export class ExtensionBoundary extends Component<
  ExtensionBoundaryProps,
  ExtensionBoundaryState
> {
  state: ExtensionBoundaryState = { failed: false };

  static getDerivedStateFromError(): ExtensionBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    logError(`extension:${this.props.extensionId}`, `${error}\n${info.componentStack}`);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}
