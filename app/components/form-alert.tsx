import { CircleAlert, CircleCheck } from "lucide-react";
import { useEffect, useRef } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";

/**
 * A form-level message. Errors use role="alert" so screen readers announce them, and take focus so keyboard users
 * land on the explanation.
 */
export function FormAlert({
  tone,
  title,
  children,
  id,
}: {
  tone: "error" | "success";
  title: string;
  children?: React.ReactNode;
  id?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tone === "error") ref.current?.focus();
  }, [tone, title, children]);

  const Icon = tone === "error" ? CircleAlert : CircleCheck;
  return (
    <Alert
      ref={ref}
      id={id}
      tabIndex={-1}
      variant={tone === "error" ? "destructive" : "default"}
      role={tone === "error" ? "alert" : "status"}
    >
      <Icon aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      {children ? <AlertDescription>{children}</AlertDescription> : null}
    </Alert>
  );
}
