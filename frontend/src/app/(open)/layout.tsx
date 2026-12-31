import { Screen } from "@/components/screen";

/** Papers and notebooks share one screen, so that one stays open while another takes the place beside it. */
export default function OpenLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Screen />
      {children}
    </>
  );
}
