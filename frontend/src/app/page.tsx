import { Suspense } from "react";

import { Library } from "@/components/library";

export default function HomePage() {
  // The library reads its view (folder, literature review) from the URL.
  return (
    <Suspense>
      <Library />
    </Suspense>
  );
}
