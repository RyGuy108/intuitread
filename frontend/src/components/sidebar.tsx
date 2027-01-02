"use client";

import { useState } from "react";
import { createPortal } from "react-dom";

import { useCredits } from "@/lib/credits";
import { openFeedback } from "@/lib/feedback";
import { laterComponent } from "@/lib/later";
import { showSidebar } from "@/lib/sidebar";

import { ArrowUp, FeedbackIcon, GearIcon, SidebarLeft } from "./icons";

const PlansDialog = laterComponent(() => import("./plans-dialog").then((code) => code.PlansDialog));

/** The top of the sidebar: the way home, and the button that closes it. */
export const SidebarTop = ({ children }: { children?: React.ReactNode }) => (
  <div className="sidebarTop">
    {children}
    <button type="button" className="iconButton sidebarHide" aria-label="Hide the folders" title="Hide the folders" onClick={() => showSidebar(false)}>
      <SidebarLeft />
    </button>
  </div>
);

/** At the start of the row of tabs while the sidebar is closed. */
export const ShowSidebar = () => (
  <button type="button" className="iconButton sidebarShow" aria-label="Show the folders" title="Show the folders" onClick={() => showSidebar(true)}>
    <SidebarLeft />
  </button>
);

/** Stays in view under the folders. */
export function SidebarFoot({ onLeave, onSettings, problem = false, children }: { onLeave?: () => void; onSettings: () => void; problem?: boolean; children?: React.ReactNode }) {
  const usage = useCredits();
  const [plans, setPlans] = useState(false);
  const paid = !!usage?.plan && usage.plan !== "Free" && !usage.trial;
  return (
    <div className="sidebarFoot">
      {!paid && (
        <button type="button" className="button primary upgradeButton" aria-haspopup="dialog" onClick={() => setPlans(true)}>
          <ArrowUp /> Upgrade
        </button>
      )}
      <button
        type="button"
        className="navLink"
        onClick={() => {
          onLeave?.();
          openFeedback();
        }}
      >
        <FeedbackIcon />
        Feedback
      </button>
      <button
        type="button"
        className="navLink"
        data-tour="settings"
        onClick={() => {
          onLeave?.();
          onSettings();
        }}
      >
        <GearIcon />
        Settings
        {problem && <span className="navProblem" role="img" aria-label="Needs attention" title="Needs attention" />}
      </button>
      {children}
      {/* On a narrow window the sidebar slides, and would carry a popup inside it along. */}
      {plans && createPortal(<PlansDialog onClose={() => setPlans(false)} />, document.body)}
    </div>
  );
}
