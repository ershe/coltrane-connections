import { useEffect, useState } from "react";
import TimelineView from "@/pages/TimelineView";
import type { TimelineYear } from "@/types";
import { fetchArchivedTimelineData } from "@/projects/coltrane-archive/data/timelineService";

export default function TimelineController() {
  const [timelineData, setTimelineData] = useState<TimelineYear[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadTimelineData() {
      try {
        setIsLoading(true);
        setError(null);
        const data = await fetchArchivedTimelineData();
        if (!cancelled) {
          setTimelineData(data);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Could not load the discography timeline.",
          );
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    loadTimelineData();
    return () => {
      cancelled = true;
    };
  }, []);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <div className="animate-pulse flex flex-col items-center gap-4">
          <div className="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin" />
          <p className="text-muted-foreground font-medium">
            Syncing sessions from database...
          </p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background p-6">
        <div className="max-w-md rounded-xl border border-destructive/50 bg-destructive/10 p-4 text-sm text-destructive">
          Failed to load discography timeline: {error}
        </div>
      </div>
    );
  }

  return (
    <main className="min-h-screen bg-background text-foreground p-2 sm:p-4 md:p-8 lg:p-12">
      <header className="max-w-4xl mx-auto mb-6 sm:mb-10 border-b pb-4 sm:pb-6">
        <h1 className="text-2xl sm:text-3xl md:text-4xl font-extrabold tracking-tight mb-2">
          Coltrane Discography
        </h1>
        <p className="text-sm sm:text-base md:text-lg text-muted-foreground">
          An interactive timeline of recording sessions (1949–1967)
        </p>
      </header>

      <TimelineView timelineData={timelineData} />
    </main>
  );
}
