import { Link, type LinkProps } from "react-router";

import { cn } from "~/lib/utils";

/** An inline text link: underlined so it is identifiable without relying on color (WCAG 1.4.1). */
export function TextLink({ className, ...props }: LinkProps) {
  return (
    <Link
      className={cn("rounded-sm font-medium text-primary underline underline-offset-4 hover:decoration-2", className)}
      {...props}
    />
  );
}
