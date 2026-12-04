---
version: alpha
name: App Template
description: >-
  Calm, legible and trustworthy. Warm neutral surfaces, one blue accent, a typeface built for legibility, and
  plain-spoken copy. A neutral starting point that each app replaces with its own identity.
colors:
  background: "oklch(0.985 0.004 85)"
  foreground: "oklch(0.21 0.012 85)"
  card: "oklch(1 0 0)"
  card-foreground: "oklch(0.21 0.012 85)"
  primary: "oklch(0.42 0.14 262)"
  primary-foreground: "oklch(0.985 0.004 85)"
  secondary: "oklch(0.94 0.008 85)"
  secondary-foreground: "oklch(0.25 0.012 85)"
  muted: "oklch(0.95 0.006 85)"
  muted-foreground: "oklch(0.45 0.012 85)"
  accent: "oklch(0.94 0.02 262)"
  accent-foreground: "oklch(0.32 0.1 262)"
  destructive: "oklch(0.52 0.19 27)"
  border: "oklch(0.89 0.008 85)"
  input: "oklch(0.6 0.012 85)"
  ring: "oklch(0.42 0.14 262)"
  dark:
    background: "oklch(0.18 0.008 85)"
    foreground: "oklch(0.95 0.006 85)"
    card: "oklch(0.22 0.008 85)"
    card-foreground: "oklch(0.95 0.006 85)"
    primary: "oklch(0.78 0.11 262)"
    primary-foreground: "oklch(0.2 0.03 262)"
    secondary: "oklch(0.28 0.008 85)"
    secondary-foreground: "oklch(0.95 0.006 85)"
    muted: "oklch(0.27 0.008 85)"
    muted-foreground: "oklch(0.75 0.01 85)"
    accent: "oklch(0.3 0.04 262)"
    accent-foreground: "oklch(0.95 0.01 262)"
    destructive: "oklch(0.72 0.16 25)"
    border: "oklch(0.32 0.008 85)"
    input: "oklch(0.56 0.01 85)"
    ring: "oklch(0.78 0.11 262)"
typography:
  display:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 2.25rem
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: -0.025em
  headline:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 1.875rem
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: -0.025em
  title:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 1.5rem
    fontWeight: 600
    lineHeight: 1.33
    letterSpacing: -0.025em
  section:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 1.25rem
    fontWeight: 600
    lineHeight: 1.4
  body-lg:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 1.125rem
    fontWeight: 400
    lineHeight: 1.55
  body:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 1rem
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 0.875rem
    fontWeight: 400
    lineHeight: 1.43
  label:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 0.875rem
    fontWeight: 500
    lineHeight: 1.43
  caption:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 0.75rem
    fontWeight: 500
    lineHeight: 1.33
rounded:
  sm: 0.3rem
  md: 0.4rem
  lg: 0.5rem
  xl: 0.7rem
  full: 9999px
spacing:
  xs: 0.25rem
  sm: 0.5rem
  md: 1rem
  lg: 1.5rem
  xl: 2rem
  2xl: 3rem
  page-gutter: 1rem
  page-gutter-wide: 1.5rem
  page-max-width: 64rem
motion:
  quick:
    duration: 150ms
    timingFunction: cubic-bezier(0.4, 0, 0.2, 1)
  standard:
    duration: 200ms
    timingFunction: ease-out
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    height: 2.25rem
    padding: 0.625rem
  button-secondary:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.secondary-foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    height: 2.25rem
    padding: 0.625rem
  button-outline:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    height: 2.25rem
    padding: 0.625rem
  button-destructive:
    backgroundColor: "{colors.background}"
    textColor: "{colors.destructive}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    height: 2.25rem
    padding: 0.625rem
  input:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.md}"
    height: 2.25rem
    padding: 0.625rem
  card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.card-foreground}"
    rounded: "{rounded.xl}"
    padding: 1.5rem
  alert-error:
    backgroundColor: "{colors.card}"
    textColor: "{colors.destructive}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.lg}"
    padding: 1rem
  badge:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.secondary-foreground}"
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
  link:
    textColor: "{colors.primary}"
    typography: "{typography.label}"
---

# App Template design system

The visual system every app starts from. Tokens live in the front matter above and in `app/app.css`; the two must
match (`test/node/design-tokens.test.ts` checks the values and their contrast). Components come from shadcn/ui
(`radix-vega` style) in `app/components/ui/`, themed only through these tokens.

## Overview

Calm, legible and trustworthy: an app people use to get something done, not a marketing site. Warm neutral surfaces
carry the content; one blue accent marks what can be acted on. Pages are quiet so the user's own data stands out.

This template's identity is deliberately plain. Each new app gives itself its own (name, accent color, voice) by
editing this file and `app/app.css` together, for example with Impeccable's `document` command.

## Colors

Two palettes, light and dark. Dark mode follows the operating system setting (`prefers-color-scheme`); there is no
toggle. Names match the CSS variables in `app/app.css` (`primary` is `--primary`) and the Tailwind classes built on
them (`bg-primary`, `text-muted-foreground`).

- **Neutrals** (`background`, `foreground`, `card`, `muted`, `border`): warm grays (hue 85), never pure black.
- **Primary** (blue, hue 262): primary buttons, links, the focus ring and the selected state. Only one primary
  action per view.
- **Accent**: a pale tint of the primary for hover and selected backgrounds.
- **Destructive** (red, hue 27): errors and destructive actions, always with an icon or words, never color alone.
- **Input**: the border of form fields, dark enough (3:1) to see the field's edge.

Contrast (WCAG 2.2 AA), checked by the test in both palettes: body text, muted text, link text and button labels
reach 4.5:1 against the surfaces they sit on; input borders, the focus ring and button edges reach 3:1.

## Typography

One family: **Atkinson Hyperlegible Next** (variable, self-hosted through `@fontsource-variable`, so no font CDN).
It was designed for low-vision readers: letters that are easy to confuse (I l 1, O 0, rn m) are clearly different.

- `display`: the home page heading (grows to 3rem on wide screens).
- `headline`: page headings (one `h1` per page).
- `title`: headings of focused pages such as sign-in.
- `section`: `h2` headings inside a page.
- `body`, `body-lg`, `body-sm`: running text; forms and tables use `body-sm`.
- `label`: buttons, form labels and links.
- `caption`: badges and small print.

Text is set in sentence case. Line length stays under about 75 characters (`max-w-xl` / `max-w-2xl` for prose).

## Layout

- One centered column, at most 64rem wide, with 1rem side padding (1.5rem from the `sm` breakpoint up).
- Spacing comes from Tailwind's 0.25rem scale; the named steps above (`xs` to `2xl`) are the ones in use. Related
  items sit `sm` to `md` apart, groups `lg` to `xl`, page sections `2xl`.
- Mobile first: every page works at 320px wide without horizontal scrolling, then widens into a two-column grid
  where it helps (the dashboard).
- Every page has a skip link to `#main`, one `h1` and landmarks: header, nav, main, footer.

## Elevation & Depth

Mostly flat. Surfaces are separated by a 1px border or ring (`border`, or `foreground` at 10% on cards) and, at most,
the faintest shadow (`shadow-xs`). No large drop shadows, no blur, no gradients.

## Shapes

Gently rounded rectangles: `md` (0.4rem) for buttons and inputs, `lg` (0.5rem) for alerts, `xl` (0.7rem) for cards,
`full` for badges. All radii derive from one variable, `--radius` (0.5rem), in `app/app.css`.

## Motion & Micro-interaction

Motion only confirms an action: color and shadow transitions of 150 to 200ms, and buttons press down by 1px. Nothing
moves on its own, nothing bounces, and nothing animates on page load. `prefers-reduced-motion` turns transitions
off (`app/app.css`).

## Voice & Content Strategy

Write like a helpful person, not a system.

- Plain, short sentences in the second person: "Check your email", not "A verification email has been dispatched".
- Buttons say what they do, as a verb: "Create account", "Sign in", "Add note", "Resend the link".
- Errors say what happened and what to do next, without blame or codes: "That email and password don't match an
  account." Never show raw server errors.
- Sentence case everywhere. No exclamation marks, no jokes in errors, no "Oops".
- Say when something will happen: "The link expires in 1 hour."
- Don't use other companies' trademarks, characters, logos or artwork in copy or images. In particular, no Pokémon
  names, logos or card art without Zach's written legal OK.

## Components

shadcn/ui components, restyled only through tokens. Prefer them to custom markup.

- **Buttons**: `default` (primary) for the one main action, `outline` or `secondary` for the rest, `destructive`
  for deleting, `link` for low-emphasis actions. Icon-only buttons need an `aria-label`.
- **Forms**: every field has a visible `<Label>` (`Field`, `FieldLabel`), a correct `type` and `autoComplete`, and
  its hint or error in `FieldDescription` / `FieldError`, linked with `aria-describedby`. Errors appear in a
  `FormAlert` that receives focus.
- **Cards**: group one task or one kind of data. Title as a heading.
- **Alerts** (`FormAlert`): `role="alert"` for errors, `role="status"` for confirmations.
- **Badges**: short status labels such as "Paid". Always words, not just color.
- **Links**: underlined (`TextLink`), in the primary color.
- **Focus**: every interactive element shows a 2px ring in `ring` color, offset from the element, on keyboard focus.

## Do's and Don'ts

- Do keep every interaction reachable and usable with the keyboard alone, in a logical order.
- Do keep one primary button per view.
- Do pair color with text or an icon for every status and error.
- Do change a color in `app/app.css` and here together, and keep the contrast test passing.
- Don't introduce new colors, fonts or radii in components; add a token instead.
- Don't use pure black (#000) text or pure white backgrounds in dark mode.
- Don't load fonts, scripts or images from third-party hosts without adding them to the CSP
  (`app/lib/security-headers.server.ts`).
- Don't use placeholder text as a label.
