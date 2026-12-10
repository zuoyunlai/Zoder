import { useEffect } from "react";
import { listenForOAuthUrls } from "../oauthEvents";
import { useAppStore } from "../state/store";

export function useBackendBootstrap(): void {
  const init = useAppStore((state) => state.init);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void listenForOAuthUrls((url) => {
      if (!cancelled) useAppStore.setState({ oauth: { url } });
    }).then((dispose) => {
      if (cancelled) dispose();
      else unlisten = dispose;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
}
