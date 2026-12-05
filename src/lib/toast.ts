import { useSyncExternalStore } from "react";

export interface Toast { id: number; text: string; error: boolean }

let toasts: Toast[] = [];
let next = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export function toast(text: string, error = false, ms = error ? 6000 : 2600): void {
  const id = next++;
  toasts = [...toasts.slice(-3), { id, text, error }];
  emit();
  setTimeout(() => { toasts = toasts.filter((t) => t.id !== id); emit(); }, ms);
}

export function useToasts(): Toast[] {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => toasts);
}
