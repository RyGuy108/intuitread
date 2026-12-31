"use client";

import { shortcutGroups } from "@/lib/shortcuts";

import { Dialog } from "./dialog";

export function ShortcutsDialog({ command, onClose }: { command: string; onClose: () => void }) {
  return (
    <Dialog title="Keyboard shortcuts" className="shortcutsDialog" onClose={onClose}>
      <div className="shortcutGroups">
        {shortcutGroups(command).map((group) => (
          <section key={group.title}>
            <h3>{group.title}</h3>
            <dl>
              {group.keys.map(({ keys, label }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>
                    {keys.map((key) => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
