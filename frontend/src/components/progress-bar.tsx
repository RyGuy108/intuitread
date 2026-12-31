export function ProgressBar({ done, total }: { done: number; total: number }) {
  return (
    <span className="progressBar" aria-hidden>
      <span style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
    </span>
  );
}
