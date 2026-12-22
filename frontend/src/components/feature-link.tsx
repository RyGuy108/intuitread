import { ArrowRight } from "./icons";

/** A row that opens one of the main tools, with a line on what it is for. */
export function FeatureLink({
  icon,
  title,
  text,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  text: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="mapPromo featureLink" onClick={onClick}>
      {icon}
      <span>
        <strong>{title}</strong>
        <span>{text}</span>
      </span>
      <ArrowRight />
    </button>
  );
}
