/**
 * The icon set.
 *
 * Hand-drawn rather than imported. This project ships exactly one runtime
 * dependency on purpose, and an icon library would be several hundred kilobytes
 * of glyphs to use six of. Every icon here is one consistent style: a 24-unit
 * grid, 1.6 stroke, round caps and joins, no fills.
 *
 * Icons are decorative in every current use — each one sits beside its own text
 * label — so they are hidden from assistive technology. An icon that ever
 * becomes the only label for a control must be given a title instead.
 */

interface IconProps {
  className?: string;
}

function svgProps(className: string | undefined): React.SVGProps<SVGSVGElement> {
  return {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    focusable: false,
    ...(className === undefined ? {} : { className }),
  };
}

/** Today — a sun low over a horizon. The day you are in, not a calendar. */
export function TodayIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...svgProps(className)}>
      <circle cx="12" cy="11" r="3.6" />
      <path d="M12 3.5v1.8M12 16.7v1.3M4.7 11h1.8M17.5 11h1.8M6.8 5.8l1.3 1.3M15.9 14.9l1.3 1.3M17.2 5.8l-1.3 1.3M8.1 14.9l-1.3 1.3" />
      <path d="M3 20.5h18" />
    </svg>
  );
}

/** Rescue — an eye at rest. The one thing the product can guide reliably. */
export function RescueIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...svgProps(className)}>
      <path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.8" />
    </svg>
  );
}

/** Insights — a small bar series. Trends over time, nothing clinical. */
export function InsightsIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...svgProps(className)}>
      <path d="M4 20V4" />
      <path d="M4 20h16" />
      <path d="M8.5 20v-5.5M13 20V9.5M17.5 20v-8" />
    </svg>
  );
}

/** Settings — sliders, not a cog. The screen is a set of choices. */
export function SettingsIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...svgProps(className)}>
      <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
      <circle cx="16" cy="7" r="2.2" />
      <circle cx="10" cy="17" r="2.2" />
    </svg>
  );
}

/** Check-in — a speech mark. What the user says, not what is measured. */
export function CheckInIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...svgProps(className)}>
      <path d="M20 14.5a2.5 2.5 0 0 1-2.5 2.5H8l-4 3.5V6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5Z" />
      <path d="M8.5 10.5h7M8.5 13.5h4" />
    </svg>
  );
}

/** Camera — used where camera state is being described. */
export function CameraIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...svgProps(className)}>
      <path d="M3 8.5A2.5 2.5 0 0 1 5.5 6h2L9 4h6l1.5 2h2A2.5 2.5 0 0 1 21 8.5v8A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5Z" />
      <circle cx="12" cy="12.5" r="3.2" />
    </svg>
  );
}
