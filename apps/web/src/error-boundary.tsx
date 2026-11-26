/** A render error shows a way out instead of a blank page; the error goes to the on-device crash log. */
import { Component, type ReactNode } from "react";
import { record } from "../../mobile/src/diagnostics";
import { useStore, useT } from "../../mobile/src/store/provider";

interface Props {
  onError: (error: unknown) => void;
  title: string;
  text: string;
  reload: string;
  children: ReactNode;
}

class Boundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    this.props.onError(error);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="crash" role="alert">
        <h2>{this.props.title}</h2>
        <p>{this.props.text}</p>
        <button className="btn" onClick={() => location.reload()}>
          {this.props.reload}
        </button>
      </div>
    );
  }
}

export function ErrorBoundary({ children }: { children: ReactNode }) {
  const { t } = useT();
  const store = useStore();
  return (
    <Boundary
      onError={(e) => record(store, "error", e)}
      title={t("crashTitle")}
      text={t("crashText")}
      reload={t("crashReload")}
    >
      {children}
    </Boundary>
  );
}
