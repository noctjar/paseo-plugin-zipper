// In-process change events, pushed to app screens over the zipper.events subscription.
export type Topic = "boxes" | "profiles" | "runs" | "job";
export interface ZipperEvent {
  topic: Topic;
  jobId?: string;
}

export function createEvents() {
  const listeners = new Set<(event: ZipperEvent) => void>();
  return {
    emit(topic: Topic, jobId?: string) {
      const event: ZipperEvent = jobId ? { topic, jobId } : { topic };
      for (const listener of listeners) listener(event);
    },
    on(listener: (event: ZipperEvent) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
export type Events = ReturnType<typeof createEvents>;
