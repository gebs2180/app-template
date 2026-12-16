/**
 * The one line under a test page's form that says who is behind it, linking to the lab's "who runs this" page.
 * Every Autonomous App Lab test page carries it (decision D2, 2026-12-15, in gebs2180/autonomy).
 */
export const WHO_RUNS_THIS_URL = "https://autoshed.app";

export function WhoRunsThis() {
  return (
    <p className="text-sm text-muted-foreground">
      Autoshed is run by Zach Gebhardt, a developer in Columbus, Ohio.{" "}
      <a className="font-medium text-primary underline underline-offset-4" href={WHO_RUNS_THIS_URL}>
        Who runs this
      </a>
    </p>
  );
}
