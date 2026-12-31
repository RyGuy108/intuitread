import { NotebookPage } from "@/components/notebook-page";

export default async function Page({ params }: { params: Promise<{ notebookId: string }> }) {
  const { notebookId } = await params;
  return <NotebookPage key={notebookId} id={notebookId} />;
}
