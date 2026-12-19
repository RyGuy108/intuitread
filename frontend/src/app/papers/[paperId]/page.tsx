import { Reader } from "@/components/reader";

export default async function PaperPage({ params }: { params: Promise<{ paperId: string }> }) {
  const { paperId } = await params;
  return <Reader paperId={paperId} />;
}
