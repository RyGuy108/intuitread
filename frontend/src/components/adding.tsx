/** The turning circle and its words, shown where an Add button was while a paper is being added. */
export function Adding({ label = "Adding…", asButton = false }: { label?: string; asButton?: boolean }) {
  return (
    <span className={asButton ? "adding asButton" : "adding"} role="status">
      <span className="spinner" aria-hidden /> {label}
    </span>
  );
}
