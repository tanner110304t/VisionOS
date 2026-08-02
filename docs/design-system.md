# Design system

The visual and interaction vocabulary. Screens compose these; they do not invent
values.

---

## Why it is hand-written

This project has one runtime dependency (`zod`) and no UI framework, and
[CONTRIBUTING.md](../CONTRIBUTING.md) is explicit about why: every package is
code that ships to a user's machine and must be trusted. The overhaul added no
dependencies. Icons are six hand-drawn SVGs; the two chart shapes are a flex row
of divs and a filled track. A charting library would have been more code shipped
than the thirty lines it saved.

---

## Files

| File                    | Contains                                             |
| ----------------------- | ---------------------------------------------------- |
| `styles/tokens.css`     | Every value a component may use                      |
| `styles/base.css`       | Element defaults and the accessibility floor         |
| `styles/components.css` | The component layer                                  |
| `styles/layout.css`     | App shell, sidebar, content region, responsive steps |
| `styles/global.css`     | Imports the four, in that order                      |

The order is load-bearing: tokens define the vocabulary, base sets defaults,
components build on both, layout arranges the result.

---

## Direction

Deep charcoal and ink rather than black. Pure black on an LCD makes every border
and elevation change read as a hard edge, and the interface loses the layered
depth it depends on to show what sits in front of what.

**One accent** (`--accent`, a muted teal) with one job: this is the product
acting, or the product's own state. It is never decoration, and never used for a
value that came from the user rather than from the application. There is no
second accent — a supporting colour with no semantic role is decoration with a
token name.

Gradients appear in exactly two places: the proportion bar's fill and the
countdown ring. Both encode a quantity.

---

## Tokens

**Surfaces** — five levels, in fixed order: `canvas` (the window), `base` (the
reading area), `raised` (a card), `overlay` (above a card), `inset` (a well
pressed into one). Plus `accented` for the one card a screen is currently about.

**Text** — contrast against `--surface-base` (#0f1720):

| Token              | Ratio  | Use                                                                                   |
| ------------------ | ------ | ------------------------------------------------------------------------------------- |
| `--text-primary`   | 14.4:1 | Headings, values                                                                      |
| `--text-secondary` | 8.3:1  | Body                                                                                  |
| `--text-muted`     | 5.1:1  | Explanatory copy — above 4.5:1 because it carries real meaning, not decoration        |
| `--text-disabled`  | 3.1:1  | Never body text; only where a control's own state already communicates unavailability |

**Spacing** `--space-1` … `--space-8` (4px → 64px). **Radius** sm/md/lg/pill.
**Elevation** three levels, each pairing a cast shadow with a light top edge —
shadow alone is nearly invisible on a dark surface, and the top edge is what
actually reads as "in front".

**Motion** — `--motion-instant/fast/base/slow` and two easings. Every duration
goes through a token so `prefers-reduced-motion` can neutralise all of them in
one place. A component with a literal `200ms` would keep animating for a user
who asked the operating system not to.

---

## Components

`button` (primary, hero, ghost, danger, link, choice) · `card` (normal, focus,
quiet) · `metric` · `chip` · `badge` · `field` · `toggle-row` · `notice` ·
`record-list` · `definition-list` · `empty-state` · `chart` (bars, proportion) ·
`ring` · `dialog` · `nav-item`.

Three deserve explanation.

### `Metric` — absence is not zero

A metric takes `value: string | null` and an `absentReason`. Null renders the
reason in muted type, not a zero. A blink rate the detector could not establish
and a blink rate of zero are different facts, and showing `0` for the first is
the single most misleading thing this interface could do.

### `EmptyState` — three kinds of nothing

`nothing-yet` (no records; using the product will produce some), `not-enough`
(records exist but too few to say anything honestly), `unavailable` (the input
does not exist here, and no amount of use will change that). They call for
different responses from the user, so they are never collapsed into "no data".

### `ChoiceGroup` — buttons, not radios

Used for the optional outcome questions. Buttons with `aria-pressed` rather than
radios, because a radio group has no way back to "unanswered" once touched.
Nothing is preselected: a default would be the product answering a question
about the user's own experience on their behalf, and every later comparison
would inherit that answer.

The selected style is driven off `aria-pressed`, so what is announced and what
is drawn cannot disagree.

---

## Accessibility

**Focus.** `:focus-visible` with a two-layer ring, in `base.css`. This is the
single most load-bearing rule in the stylesheet — before it, the application was
keyboard-operable but gave no indication of where focus was.

**Colour is never the only signal.** Every status chip carries a word, a colour,
_and_ a marker shape that differs between states: filled (low), filled (moderate),
hollow (elevated), dashed (unavailable). The selected nav item carries an accent
bar, a raised background, and `aria-current` — three marks, not one.

**Motion.** Neutralised twice: the duration tokens collapse under
`prefers-reduced-motion`, and a catch-all in `base.css` clamps any animation or
transition that was written without a token. No state in the application is
communicated by movement alone; the live chip's pulse duplicates a word that is
already there.

**Headings.** One `h1` per screen, in `screen-head`. Cards render `h2`. The
order is walkable without visual inspection.

**Charts.** `BarSeries` exposes `role="img"` with a caption plus a visually
hidden list of every datum; `Proportion` labels the track with the same fact in
words. The underlying figures are always also stated as text nearby — the chart
shows the shape, the text carries the fact.

**Targets.** Buttons are 36px minimum, hero buttons 48px.

---

## Responsive behaviour

The window enforces a minimum of 880 × 620 (`src/main/window.ts`). The shell
handles narrower anyway, because a display-scaling change or a browser-level
zoom produces the same effect and the minimum size prevents neither.

| Breakpoint   | Behaviour                                                                                            |
| ------------ | ---------------------------------------------------------------------------------------------------- |
| ≤ 1000px     | Sidebar narrows to 196px, content padding reduces                                                    |
| ≤ 760px      | Sidebar becomes a horizontal scrolling bar; its duplicate status block is hidden rather than crammed |
| ≤ 620px tall | Content padding reduces                                                                              |

The window itself never scrolls (`body { overflow: hidden }`); the sidebar and
the content region scroll independently. Navigation and camera status therefore
stay on screen at every scroll position — the two things a user needs to be able
to check at any moment are the two that must never scroll away.

Wide content uses `.scroll-x` so it scrolls inside its own container rather than
widening the page. Headings and paragraphs use `overflow-wrap: anywhere` so a
long unbroken string cannot force a horizontal scrollbar.

---

## Title bar

The standard Windows frame, deliberately. A custom frame means reimplementing
drag regions, minimise/maximise/close, snap layouts, and high-contrast theming —
a large surface of native behaviour to re-create imperfectly, for an aesthetic
gain, in a product whose users are working and want their window to behave like
every other window.
