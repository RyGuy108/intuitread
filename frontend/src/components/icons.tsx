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

export const Tray = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 9h3l1 1.5h3l1-1.5h3" />
    <path d="M4 3.5h8l1.5 5.5v3.5h-11V9L4 3.5Z" />
  </Icon>
);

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

export const Pilcrow = (p: IconProps) => (
  <Icon {...p}>
    <path d="M11.5 3H7a2.5 2.5 0 0 0 0 5h1.5M8.5 3v10M11 3v10" />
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

export const Pencil = (p: IconProps) => (
  <Icon {...p}>
    <path d="m10.5 3 2.5 2.5L6 12.5H3.5V10L10.5 3Z" />
  </Icon>
);

export const PageIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 2.5h5l3 3v8H4z" />
    <path d="M9 2.5v3h3" />
  </Icon>
);

export const TextLines = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 4h10M3 7h10M3 10h10M3 13h6" />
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
