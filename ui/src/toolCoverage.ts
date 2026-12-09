export function missingToolNames(
  allowed: string[],
  available: ReadonlySet<string> | null,
): string[] {
  if (!available) return [];
  const missing: string[] = [];
  for (const value of allowed) {
    const name = value.trim();
    if (!name || /[()[\]{}*?]/.test(name)) continue;
    if (!available.has(name)) missing.push(name);
  }
  return missing;
}
