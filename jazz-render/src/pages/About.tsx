import { Link } from "react-router";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export default function About() {
  return (
    <main className="min-h-screen bg-background text-foreground p-2 sm:p-4 md:p-8 lg:p-12">
      <header className="max-w-4xl mx-auto mb-6 sm:mb-10 border-b pb-4 sm:pb-6">
        <h1 className="text-2xl sm:text-3xl md:text-4xl font-extrabold tracking-tight mb-2">
          About Jazz Render
        </h1>
        <p className="text-sm sm:text-base md:text-lg text-muted-foreground">
          Exploring John Coltrane&apos;s recording sessions and musician
          collaborations (1949–1967)
        </p>
      </header>

      <div className="max-w-4xl mx-auto grid gap-6 sm:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>3D Collaboration Network</CardTitle>
            <CardDescription>
              Interactive force-directed graph of sessions and bandmates
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>
              Musicians are arranged along chronological radial rings from 1949
              to 1967 and color-coded by primary instrument role, allowing you to
              trace ensembles and recurring collaborators across eras.
            </p>
            <Link
              to="/"
              className="inline-block text-foreground underline underline-offset-4 hover:text-primary"
            >
              Open Network &rarr;
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Discography Timeline</CardTitle>
            <CardDescription>
              Year-by-year archive of sessions and releases
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>
              Browse recording sessions chronologically, inspect performing
              lineups, and view album credits across John Coltrane&apos;s career
              as both sideman and bandleader.
            </p>
            <Link
              to="/archive"
              className="inline-block text-foreground underline underline-offset-4 hover:text-primary"
            >
              View Archive &rarr;
            </Link>
          </CardContent>
        </Card>

        <Card className="sm:col-span-2">
          <CardHeader>
            <CardTitle>Data &amp; Methodology</CardTitle>
            <CardDescription>
              Curated Discogs session credits
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            <p>
              Session and personnel records are sourced from Discogs,
              deduplicated across releases, and filtered to highlight performing
              musicians while excluding non-performing production credits and
              posthumous compilation bloat.
            </p>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
