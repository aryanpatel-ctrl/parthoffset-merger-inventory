import PlatePage from "./PlatePage";

/** The Coating Plate page (owner 2026-12-25: the old form removed): the shared plate page */
export default function CoatingPlateForm(props) {
  return <PlatePage kind="coating" {...props} />;
}
