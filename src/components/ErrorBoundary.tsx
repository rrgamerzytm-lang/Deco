import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "./ui/button";

type Props = { children: ReactNode };
type State = { error: Error | null };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("App ErrorBoundary:", error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-[60vh] items-center justify-center px-4">
          <div className="glass max-w-md rounded-2xl p-8 text-center">
            <h1 className="text-xl font-bold">Something went wrong</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Please refresh or return to the shop.
            </p>
            <Button
              variant="glow"
              className="mt-5"
              onClick={() => {
                this.setState({ error: null });
                window.location.href = "/";
              }}
            >
              Back to home
            </Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
