// React Query hooks over the Zipper RPCs, and the push-event subscription
// that keeps them fresh while a Zipper screen is mounted.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import {
  boxesListRpc,
  cronPreviewRpc,
  eventsSubscription,
  jobRpc,
  modelsListRpc,
  profilesListRpc,
  projectsListRpc,
  runsListRpc,
  statusRpc,
} from "../shared/contracts";

export const keys = {
  all: ["zipper"] as const,
  status: ["zipper", "status"] as const,
  boxes: ["zipper", "boxes"] as const,
  profiles: ["zipper", "profiles"] as const,
  runs: ["zipper", "runs"] as const,
  projects: ["zipper", "projects"] as const,
  jobs: ["zipper", "job"] as const,
  job: (jobId: string) => ["zipper", "job", jobId] as const,
  models: (providerId: string, box: string) => ["zipper", "models", providerId, box] as const,
  cron: (cron: string, timezone: string) => ["zipper", "cron", cron, timezone] as const,
};

/** Refetch what changed when the server pushes an event. Mount once per screen. */
export function useZipperEvents() {
  const queryClient = useQueryClient();
  return useSubscription(eventsSubscription, {}, (event) => {
    switch (event.topic) {
      case "boxes":
        void queryClient.invalidateQueries({ queryKey: keys.boxes });
        void queryClient.invalidateQueries({ queryKey: keys.status });
        break;
      case "profiles":
        void queryClient.invalidateQueries({ queryKey: keys.profiles });
        break;
      case "runs":
        void queryClient.invalidateQueries({ queryKey: keys.runs });
        void queryClient.invalidateQueries({ queryKey: keys.profiles });
        break;
      case "job":
        void queryClient.invalidateQueries({ queryKey: event.jobId ? keys.job(event.jobId) : keys.jobs });
        break;
    }
  });
}

export function useStatus() {
  const call = useRpc(statusRpc);
  return useQuery({ queryKey: keys.status, queryFn: () => call({}) });
}

export function useBoxes() {
  const call = useRpc(boxesListRpc);
  // Load figures (cpu, memory) change without events; poll gently.
  return useQuery({ queryKey: keys.boxes, queryFn: () => call({}), refetchInterval: 15_000 });
}

export function useProfiles() {
  const call = useRpc(profilesListRpc);
  return useQuery({ queryKey: keys.profiles, queryFn: () => call({}) });
}

export function useRuns() {
  const call = useRpc(runsListRpc);
  return useQuery({ queryKey: keys.runs, queryFn: () => call({}) });
}

export function useProjects() {
  const call = useRpc(projectsListRpc);
  return useQuery({ queryKey: keys.projects, queryFn: () => call({}) });
}

export function useJob(jobId: string | null) {
  const call = useRpc(jobRpc);
  return useQuery({
    queryKey: keys.job(jobId ?? ""),
    queryFn: () => call({ jobId: jobId ?? "" }),
    enabled: Boolean(jobId),
    // Events drive updates; the interval only covers a missed event.
    refetchInterval: (query) => (query.state.data?.status === "running" ? 4_000 : false),
  });
}

export function useModels(providerId: string, box: string) {
  const call = useRpc(modelsListRpc);
  return useQuery({
    queryKey: keys.models(providerId, box),
    queryFn: () => call({ providerId, ...(box ? { box } : {}) }),
    enabled: providerId.trim() !== "",
    staleTime: 60_000,
  });
}

export function useCronPreview(cron: string, timezone: string) {
  const call = useRpc(cronPreviewRpc);
  const value = useDebounced(cron.trim(), 300);
  const zone = useDebounced(timezone, 300);
  return useQuery({
    queryKey: keys.cron(value, zone),
    queryFn: () => call({ cron: value, timezone: zone }),
    enabled: value !== "" && zone !== "",
    staleTime: 30_000,
  });
}

export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}
