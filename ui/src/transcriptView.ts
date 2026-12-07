export interface DeferredTranscript<T> {
  currentId: string | null;
  items: T[];
}

export function visibleTranscript<T>(
  deferred: DeferredTranscript<T>,
  currentId: string | null,
  items: T[],
): T[] {
  return deferred.currentId === currentId ? deferred.items : items;
}
