export interface Extension<T> {
  id: string;
  point: string;
  priority?: number;
  value: T;
}

export interface ExtensionRegistry {
  register<T>(extension: Extension<T>): () => void;
  unregister(id: string): void;
  request<T>(point: string): Extension<T>[];
  list(): Extension<unknown>[];
  setDisabled(ids: readonly string[]): void;
  disabled(): readonly string[];
}

export function createExtensionRegistry(
  initial: Extension<unknown>[] = [],
): ExtensionRegistry {
  let items = [...initial];
  let disabledIds = new Set<string>();

  function unregister(id: string) {
    items = items.filter((item) => item.id !== id);
  }

  return {
    register<T>(extension: Extension<T>) {
      unregister(extension.id);
      items.push(extension as Extension<unknown>);
      return () => unregister(extension.id);
    },
    unregister,
    request<T>(point: string) {
      return items
        .filter((item) => item.point === point && !disabledIds.has(item.id))
        .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0))
        .map((item) => item as Extension<T>);
    },
    list() {
      return [...items].sort((left, right) =>
        left.point === right.point
          ? left.id.localeCompare(right.id)
          : left.point.localeCompare(right.point),
      );
    },
    setDisabled(ids) {
      disabledIds = new Set(ids);
    },
    disabled() {
      return [...disabledIds];
    },
  };
}

export const extensionRegistry = createExtensionRegistry();
