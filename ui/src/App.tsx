import { useEffect } from "react";
import { ChatPane } from "./components/ChatPane";
import { SessionList } from "./components/SessionList";
import { StatusBar } from "./components/StatusBar";
import { useAppStore } from "./state/store";

function currentModel(configOptions: unknown): string | undefined {
  if (!Array.isArray(configOptions)) return undefined;
  const model = configOptions.find(
    (option) =>
      typeof option === "object" &&
      option !== null &&
      (option as { id?: string }).id === "model",
  );
  return (model as { currentValue?: string } | undefined)?.currentValue;
}

export default function App() {
  const status = useAppStore((state) => state.status);
  const sessions = useAppStore((state) => state.sessions);
  const currentId = useAppStore((state) => state.currentId);
  const usage = useAppStore((state) => state.usage);
  const configOptions = useAppStore((state) => state.configOptions);
  const error = useAppStore((state) => state.error);
  const items = useAppStore((state) => state.items);
  const init = useAppStore((state) => state.init);
  const newSession = useAppStore((state) => state.newSession);
  const openSession = useAppStore((state) => state.openSession);
  const send = useAppStore((state) => state.send);
  const cancel = useAppStore((state) => state.cancel);

  useEffect(() => {
    void init();
  }, [init]);

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <div className="flex min-h-0 flex-1">
        <SessionList
          sessions={sessions}
          currentId={currentId}
          onOpen={(id) => void openSession(id)}
          onNew={() => void newSession()}
        />
        <main className="flex min-h-0 flex-1 flex-col">
          {error ? (
            <div className="border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive">
              {error}
            </div>
          ) : null}
          <div className="flex flex-1 flex-col overflow-hidden">
            {currentId ? (
              <ChatPane
                items={items}
                streaming={status === "streaming"}
                onSend={(text) => void send(text)}
                onCancel={() => void cancel()}
              />
            ) : (
              <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                选择或新建会话开始
              </div>
            )}
          </div>
        </main>
      </div>
      <StatusBar
        status={status}
        model={currentModel(configOptions)}
        usage={usage}
      />
    </div>
  );
}
