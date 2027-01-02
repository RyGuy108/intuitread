// A small, hand-drawn icon set: 16px grid, 1.5px stroke, round caps.
// Icons are decorative; every control that uses one also has a text label or aria-label.

import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

function Icon({ children, ...props }: IconProps) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

export const ChevronLeft = (p: IconProps) => (
  <Icon {...p}>
    <path d="M10 3.5 5.5 8l4.5 4.5" />
  </Icon>
);

export const ChevronRight = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 3.5 10.5 8 6 12.5" />
  </Icon>
);

export const Plus = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 3.5v9M3.5 8h9" />
  </Icon>
);

export const MenuIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
  </Icon>
);

export const Minus = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 8h9" />
  </Icon>
);

export const Search = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="7" cy="7" r="4.25" />
    <path d="m10.25 10.25 3 3" />
  </Icon>
);

export const Stack = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 5.5 8 3l5.5 2.5L8 8 2.5 5.5Z" />
    <path d="m2.5 8.25 5.5 2.5 5.5-2.5M2.5 10.75l5.5 2.5 5.5-2.5" />
  </Icon>
);

export const PeoplePlus = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="6.25" cy="5.5" r="2.5" />
    <path d="M1.75 13c.5-2.4 2.3-3.6 4.5-3.6s4 1.2 4.5 3.6M12.5 5.5v4M10.5 7.5h4" />
  </Icon>
);

export const FolderPlus = (p: IconProps) => (
  <Icon {...p}>
    <path d="M1.75 4.25a1 1 0 0 1 1-1h3l1.5 1.5h6a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z" />
    <path d="M8 7v4M6 9h4" />
  </Icon>
);

export const HomeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2 7.25 8 2.25l6 5M3.5 6v7a.75.75 0 0 0 .75.75h7.5A.75.75 0 0 0 12.5 13V6M6.5 13.75v-4h3v4" />
  </Icon>
);

/** The mark of IntuitRead, always beside its name. Its two colors follow the theme, in globals.css. */
export const BrandMark = () => (
  <svg className="brandMark" width="26" height="26" viewBox="93 93 326 326" aria-hidden focusable="false">
    <path d={BRACKET} />
    <path d={BRACKET} transform="matrix(-1 0 0 1 512 0)" />
    <rect x="230" y="226" width="52" height="128" rx="8" />
    <circle cx="256" cy="176" r="30" />
  </svg>
);
const BRACKET =
  "M129 93H193Q201 93 201 101V125Q201 133 193 133H143Q133 133 133 143V369Q133 379 143 379H193Q201 379 201 387V411Q201 419 193 419H129Q93 419 93 383V129Q93 93 129 93Z";

export const FolderIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 4.5a1 1 0 0 1 1-1h2.8l1.4 1.5h4.8a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7.5Z" />
  </Icon>
);

export const Download = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 2.5v8M4.75 7.25 8 10.5l3.25-3.25M3 13h10" />
  </Icon>
);

export const Upload = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 10.5v-8M4.75 5.75 8 2.5l3.25 3.25M3 13h10" />
  </Icon>
);

export const Cursor = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 2.75 12.5 8l-3.75.9L7 12.75 4 2.75Z" />
  </Icon>
);

export const Crop = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4.5 1.75v9.75h9.75M1.75 4.5h9.75v9.75" />
  </Icon>
);

export const SidebarRight = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M10 3v10" />
  </Icon>
);

export const SidebarLeft = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M6 3v10" />
  </Icon>
);

/** Two pages beside each other. */
export const Columns = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M8 3v10" />
  </Icon>
);

/** One of two sides. */
export const OneSide = ({ right = false, ...p }: IconProps & { right?: boolean }) => (
  <Icon {...p}>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M8 3v10" />
    <rect x={right ? 9.75 : 3.75} y="4.75" width="2.5" height="6.5" rx="0.5" fill="currentColor" stroke="none" />
  </Icon>
);

/** Two sides, apart. */
export const Separate = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 3H3.5A1.5 1.5 0 0 0 2 4.5v7A1.5 1.5 0 0 0 3.5 13H6M10 3h2.5A1.5 1.5 0 0 1 14 4.5v7a1.5 1.5 0 0 1-1.5 1.5H10M8 2.5v1M8 6v1M8 9v1M8 12.5v1" />
  </Icon>
);

/** A page that leaves for a window of its own. */
export const PopOut = (p: IconProps) => (
  <Icon {...p}>
    <path d="M7 3.5H4A1.5 1.5 0 0 0 2.5 5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9" />
    <path d="M9.5 2.5h4v4M13.25 2.75 8 8" />
  </Icon>
);

export const Pencil = (p: IconProps) => (
  <Icon {...p}>
    <path d="m10.5 3 2.5 2.5L6 12.5H3.5V10L10.5 3Z" />
  </Icon>
);

export const Trash = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" />
  </Icon>
);

export const ListIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 4h7M6 8h7M6 12h7M3 4h.01M3 8h.01M3 12h.01" />
  </Icon>
);

export const Grip = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" strokeWidth="2" />
  </Icon>
);

export const MarginIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 3h7v10h-7zM11.5 4.5h2M11.5 7h2M11.5 9.5h2" />
  </Icon>
);

export const Sparkle = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 2v3M8 11v3M2 8h3M11 8h3" />
    <path d="M8 5.5 9 7l1.5 1L9 9l-1 1.5L7 9 5.5 8 7 7z" />
  </Icon>
);

export const ChevronUp = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 10 8 5.5 12.5 10" />
  </Icon>
);

export const ChevronDown = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 6 8 10.5 12.5 6" />
  </Icon>
);

export const More = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="3.5" cy="8" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="12.5" cy="8" r="0.9" fill="currentColor" stroke="none" />
  </Icon>
);

export const GridIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2.5" y="2.5" width="4.25" height="4.25" rx="0.75" />
    <rect x="9.25" y="2.5" width="4.25" height="4.25" rx="0.75" />
    <rect x="2.5" y="9.25" width="4.25" height="4.25" rx="0.75" />
    <rect x="9.25" y="9.25" width="4.25" height="4.25" rx="0.75" />
  </Icon>
);

export const ColumnsIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 3h11v10h-11zM6.2 3v10M9.8 3v10" />
  </Icon>
);

export const Copy = (p: IconProps) => (
  <Icon {...p}>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.25" />
    <path d="M10.5 5.5V3.75c0-.7-.55-1.25-1.25-1.25h-5.5c-.7 0-1.25.55-1.25 1.25v5.5c0 .7.55 1.25 1.25 1.25H5.5" />
  </Icon>
);

export const Check = (p: IconProps) => (
  <Icon {...p}>
    <path d="m3.5 8.5 3 3 6-7" />
  </Icon>
);

export const Paperclip = (p: IconProps) => (
  <Icon {...p}>
    <path d="m13 7.5-5.2 5.2a3 3 0 0 1-4.25-4.25l5.6-5.6a2 2 0 0 1 2.83 2.83L6.4 11.3a1 1 0 0 1-1.42-1.42L10 4.9" />
  </Icon>
);

export const Close = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Icon>
);

export const ArrowUp = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 13V3.5M4 7.25 8 3.25l4 4" />
  </Icon>
);
export const ArrowDown = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 3v9.5M4 8.75l4 4 4-4" />
  </Icon>
);
export const CodeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5" />
  </Icon>
);
/** A line across the page. */
export const AlignLeft = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 3.5h11M2.5 6.5h7M2.5 9.5h11M2.5 12.5h7" />
  </Icon>
);

export const AlignCenter = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 3.5h11M4.5 6.5h7M2.5 9.5h11M4.5 12.5h7" />
  </Icon>
);

export const AlignRight = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 3.5h11M6.5 6.5h7M2.5 9.5h11M6.5 12.5h7" />
  </Icon>
);

export const AlignBoth = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 3.5h11M2.5 6.5h11M2.5 9.5h11M2.5 12.5h11" />
  </Icon>
);

export const ChecklistIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m2 4 1 1 2-2M8 4h5.500M2.500 10h2.500v2.500H2.500zM8 11.200h5.500" />
  </Icon>
);

/** A picture with lines beside it, above and below. */
export const WrapIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.500 2.500h11M2.500 5.500h5v5h-5zM10 6h3.500M10 8h3.500M10 10h3.500M2.500 13.500h11" />
  </Icon>
);

export const PageIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3.500" y="2" width="9" height="12" rx="1" />
    <path d="M6 5h4M6 7.500h4M6 10h2.500" />
  </Icon>
);

export const LineIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2 8h12" />
  </Icon>
);

export const ArrowRight = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 8h10M9 4l4 4-4 4" />
  </Icon>
);

export const ArrowLeft = (p: IconProps) => (
  <Icon {...p}>
    <path d="M13 8H3M7 4 3 8l4 4" />
  </Icon>
);

export const DocIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 1.75h5.25L12.5 5v9.25H4z" />
    <path d="M9 1.75V5.25h3.5M6 8.5h4.5M6 11h4.5" />
  </Icon>
);

export const QuoteIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 9.25c0-2.4 1.1-4.1 3.25-4.75M3 9.25h2.75V12H3V9.25ZM9.25 9.25c0-2.4 1.1-4.1 3.25-4.75M9.25 9.25H12V12H9.25V9.25Z" />
  </Icon>
);

export const HelpIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M6.4 6.4c.2-.9.8-1.4 1.7-1.4 1 0 1.7.6 1.7 1.5 0 1.2-1.8 1.4-1.8 2.7M8 11.1h.01" />
  </Icon>
);

export const KeyboardIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="1.5" y="4" width="13" height="8.5" rx="1.5" />
    <path d="M4.25 6.75h.01M6.75 6.75h.01M9.25 6.75h.01M11.75 6.75h.01M5.5 9.75h5" />
  </Icon>
);

/** A speech bubble: asking, or telling the makers something. */
export const FeedbackIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.75 3h8.5c.7 0 1.25.55 1.25 1.25v5.5c0 .7-.55 1.25-1.25 1.25H8l-3 2.5V11H3.75c-.7 0-1.25-.55-1.25-1.25v-5.5C2.5 3.55 3.05 3 3.75 3Z" />
  </Icon>
);

export const CommentIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.75 3h8.5c.7 0 1.25.55 1.25 1.25v5.5c0 .7-.55 1.25-1.25 1.25H8l-3 2.5V11H3.75c-.7 0-1.25-.55-1.25-1.25v-5.5C2.5 3.55 3.05 3 3.75 3ZM5.5 5.9h5M5.5 8.1h3" />
  </Icon>
);

/** An open book: what to read and know before a paper. */
export const BookIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 4.5C6.7 3.4 4.8 3 2.5 3v9c2.3 0 4.2.4 5.5 1.5 1.3-1.1 3.2-1.5 5.5-1.5V3C11.2 3 9.3 3.4 8 4.5ZM8 4.5v9" />
  </Icon>
);

/** Where one was in a paper. */
export const BookmarkIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 2.5h8v11l-4-3-4 3Z" />
  </Icon>
);

/** A painter's palette: how the app looks. */
export const PaletteIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 2.5a5.5 5.5 0 1 0 0 11c.9 0 1.3-.6 1.3-1.2 0-.9-.8-1.1-.8-1.9 0-.6.5-1.1 1.2-1.1h1.5c1.3 0 2.3-1 2.3-2.3C13.5 4.4 11 2.5 8 2.5Z" />
    <path d="M5.2 8.2h.01M6.3 5.6h.01M9.3 5.1h.01" strokeWidth="1.8" />
  </Icon>
);

/** A stack of coins: the credits the AI uses. */
export const CoinIcon = (p: IconProps) => (
  <Icon {...p}>
    <ellipse cx="8" cy="4.5" rx="5.25" ry="2.25" />
    <path d="M2.75 4.5V8c0 1.25 2.35 2.25 5.25 2.25S13.25 9.25 13.25 8V4.5M2.75 8v3.5c0 1.25 2.35 2.25 5.25 2.25s5.25-1 5.25-2.25V8" />
  </Icon>
);

/** Three sliders: settings. */
export const GearIcon = (p: IconProps) => (
  <Icon {...p}>
    <path
      transform="scale(0.6667)"
      style={{ strokeWidth: 2.1 }}
      d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"
    />
    <circle cx="8" cy="8" r="2" />
  </Icon>
);

export const SettingsIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.25 4h6.5M12 4h1.75M2.25 8H4M7.25 8h6.5M2.25 12h5.5M11 12h2.75" />
    <circle cx="10.4" cy="4" r="1.6" />
    <circle cx="5.6" cy="8" r="1.6" />
    <circle cx="9.4" cy="12" r="1.6" />
  </Icon>
);

/** A processor: which AI model answers. */
export const ChipIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="4" y="4" width="8" height="8" rx="1.25" />
    <path d="M6.25 1.75V4M9.75 1.75V4M6.25 12v2.25M9.75 12v2.25M1.75 6.25H4M1.75 9.75H4M12 6.25h2.25M12 9.75h2.25" />
  </Icon>
);

/** Two arrows in a circle: kept up to date somewhere else. */
export const SyncIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M13.25 6.75A5.5 5.5 0 0 0 3.5 4.9L2.25 6.25M2.25 2.75v3.5h3.5M2.75 9.25a5.5 5.5 0 0 0 9.75 1.85l1.25-1.35M13.75 13.25v-3.5h-3.5" />
  </Icon>
);

export const GlobeIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M2.25 8h11.5M8 2.25c1.7 1.6 2.5 3.5 2.5 5.75S9.7 12.15 8 13.75C6.3 12.15 5.5 10.25 5.5 8S6.3 3.85 8 2.25Z" />
  </Icon>
);

export const PeopleIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="6" cy="5.75" r="2.4" />
    <path d="M1.5 13c.5-2.3 2.3-3.5 4.5-3.5s4 1.2 4.5 3.5M10.5 3.6a2.3 2.3 0 0 1 0 4.3M12.2 9.9c1.2.5 2 1.6 2.3 3.1" />
  </Icon>
);

export const PersonIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="5.5" r="2.75" />
    <path d="M2.75 13.5c.6-2.6 2.7-4 5.25-4s4.65 1.4 5.25 4" />
  </Icon>
);

/** Google's own mark, in its colors, for its sign-in button. */
export const GoogleMark = () => (
  <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);

export const PinIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5.5 2.5h5M6.25 2.5v4L4.5 9h7L9.75 6.5v-4M8 9v4.5" />
  </Icon>
);
export const TagIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.75 7.5V3.25a.5.5 0 0 1 .5-.5H7.5l5.6 5.6a.7.7 0 0 1 0 1l-3.75 3.75a.7.7 0 0 1-1 0z" />
    <path d="M5.5 5.5h.01" />
  </Icon>
);
export const Expand = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9.5 2.75h3.75V6.5M13 3 8.75 7.25M6.5 13.25H2.75V9.5M3 13l4.25-4.25" />
  </Icon>
);
export const FilterIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 4h11M4.5 8h7M6.5 12h3" />
  </Icon>
);
export const NotebookIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="4" y="2" width="9.5" height="12" rx="1.25" />
    <path d="M6.5 2v12M2.5 5H4M2.5 8H4M2.5 11H4M8.75 5.25h2.5" />
  </Icon>
);
export const LinkIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6.75 9.25a2.5 2.5 0 0 0 3.6.1l2-2a2.5 2.5 0 0 0-3.5-3.55l-1 1M9.25 6.75a2.5 2.5 0 0 0-3.6-.1l-2 2a2.5 2.5 0 0 0 3.5 3.55l1-1" />
  </Icon>
);
export const TableIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2.5" y="3" width="11" height="10" rx="1" />
    <path d="M2.5 6.5h11M2.5 9.75h11M6.5 6.5V13" />
  </Icon>
);
export const NumbersIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6.5 4h7M6.5 8h7M6.5 12h7M2.5 3l1-.5v3M2.4 7.1c.8-.9 2-.1 1.4.8L2.5 9.2h1.6M2.5 11h1.5l-.9 1c1.300 0 1.200 1.500-.6 1.300" />
  </Icon>
);

export const OutlineIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 3.5h11M5.5 8h8M8.5 12.5h5" />
  </Icon>
);

export const VideoIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="3.500" width="12" height="9" rx="1.500" />
    <path d="M6.800 6v4l3.200-2z" />
  </Icon>
);

export const SoundIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.500 7v2M5.250 4.500v7M8 2.500v11M10.750 5v6M13.500 7v2" />
  </Icon>
);

export const PictureIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2" y="2.75" width="12" height="10.5" rx="1.5" />
    <circle cx="5.5" cy="6.25" r="1.1" />
    <path d="m2.5 12 3.6-3.2 2.2 1.9 2.4-2.6 3 3.1" />
  </Icon>
);

export const UndoIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5.5 3 2.75 5.75 5.5 8.5" />
    <path d="M2.75 5.75H9.5a3.5 3.5 0 0 1 0 7H6" />
  </Icon>
);

export const Warning = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 2.25 14.25 13H1.75z" />
    <path d="M8 6.5v3M8 11.25h.01" />
  </Icon>
);

export const ClockIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M8 4.75V8l2.25 1.5" />
  </Icon>
);

export const RedoIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m10.5 3 2.75 2.75L10.5 8.5" />
    <path d="M13.25 5.75H6.5a3.5 3.5 0 0 0 0 7H10" />
  </Icon>
);

/** Find and replace, apart from the magnifier that finds notes. */
export const FindIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2 3.5h7M2 7h3.5M2 10.5h3" />
    <circle cx="9.75" cy="9" r="2.9" />
    <path d="m11.9 11.2 2.1 2.1" />
  </Icon>
);
