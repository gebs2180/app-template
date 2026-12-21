/**
 * The disclosed price click on the landing page: a card per plan with its monthly price and a "Choose plan" button.
 * A click is counted (fetch POST /price-click, once per plan, visitor and day) and opens a dialog that says plainly that
 * nothing is for sale yet and nothing was charged, then offers the waitlist. Nothing here links to a payment
 * (test/node/price-click-guard.test.ts). See docs/landing-page.md.
 */
import { useRef, useState, useSyncExternalStore } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { formatMonthly, type PriceClickPlan } from "~/lib/price-click";
import { site } from "~/lib/site";
import { HONEYPOT_FIELD } from "~/lib/waitlist";

/**
 * What the dialog says. Both phrases in NOT_FOR_SALE_PHRASES (app/lib/price-click.ts) appear here word for word, so a
 * test plan can quote them; test/workers/price-click.test.tsx holds that.
 */
export function NotForSaleMessage({ planName }: { planName: string }) {
  return (
    <>
      Thanks for choosing {planName}. {site.name} isn&apos;t ready yet: nothing is for sale yet, and nothing was
      charged. We counted your click to help decide whether to build it and what to charge.
    </>
  );
}

export function PlanCards({ plans, waitlistFieldId }: { plans: PriceClickPlan[]; waitlistFieldId: string }) {
  const [chosen, setChosen] = useState<PriceClickPlan | null>(null);
  const toWaitlist = useRef(false);
  return (
    <section id="plans" className="flex scroll-mt-4 flex-col gap-5" aria-labelledby="plans-heading">
      <div className="flex flex-col gap-1">
        <h2 id="plans-heading" className="text-xl font-semibold">
          Plans
        </h2>
        {/* Template copy */}
        <p className="max-w-xl text-muted-foreground">Prices are per month, in US dollars.</p>
      </div>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {plans.map((plan) => (
          <PlanCard key={plan.id} plan={plan} onChoose={() => setChosen(plan)} />
        ))}
      </ul>
      <Dialog
        open={chosen !== null}
        onOpenChange={(open) => {
          if (!open) setChosen(null);
        }}
      >
        <DialogContent
          onCloseAutoFocus={(event) => {
            if (!toWaitlist.current) return;
            toWaitlist.current = false;
            const field = document.getElementById(waitlistFieldId);
            if (!field) return;
            event.preventDefault();
            field.scrollIntoView({ block: "center" });
            field.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{chosen?.name ?? "This plan"} isn&apos;t available yet</DialogTitle>
            <DialogDescription>
              <NotForSaleMessage planName={chosen?.name ?? "a plan"} />
            </DialogDescription>
          </DialogHeader>
          <p>Join the waitlist to hear when it&apos;s ready, and what it will cost.</p>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Close</Button>
            </DialogClose>
            <DialogClose asChild>
              <Button
                onClick={() => {
                  toWaitlist.current = true;
                }}
              >
                Join the waitlist
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

const noSubscription = () => () => {};

/**
 * One plan. The click is sent with fetch, not a React Router form: whatever /price-click answers (a 404 from a stale
 * tab after the plans changed, say), the visitor still gets the dialog, never an error page. The button waits for
 * hydration, so a click can't fall back to a plain form post that would skip the dialog and its disclosure.
 */
function PlanCard({ plan, onChoose }: { plan: PriceClickPlan; onChoose: () => void }) {
  // False in the server's HTML and during hydration, true once React runs in the browser.
  const hydrated = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  const honeypotId = `${HONEYPOT_FIELD}-${plan.id}`;
  return (
    <li className="flex flex-col gap-4 rounded-xl p-5 ring-1 ring-foreground/10">
      <div className="flex flex-col gap-1">
        <h3 className="font-semibold break-words">{plan.name}</h3>
        <p>
          <span className="text-3xl font-semibold tabular-nums">{formatMonthly(plan.monthlyCents)}</span>
          <span className="text-muted-foreground"> a month</span>
        </p>
      </div>
      <form
        method="post"
        action="/price-click"
        className="mt-auto"
        onSubmit={(event) => {
          event.preventDefault();
          onChoose();
          // Counting is best effort: the answer is the same for every click, so nothing is read from it.
          void fetch("/price-click", { method: "POST", body: new FormData(event.currentTarget) }).catch(() => {});
        }}
      >
        <input type="hidden" name="plan" value={plan.id} />
        {/* Honeypot: off screen, out of the tab order and hidden from screen readers. */}
        <div className="absolute -left-[10000px]" aria-hidden="true">
          <label htmlFor={honeypotId}>Leave this empty</label>
          <input id={honeypotId} name={HONEYPOT_FIELD} type="text" tabIndex={-1} autoComplete="off" />
        </div>
        <Button type="submit" className="w-full" disabled={!hydrated}>
          Choose plan
        </Button>
      </form>
    </li>
  );
}
