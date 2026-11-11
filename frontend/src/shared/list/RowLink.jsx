import { Link } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router-dom";

/**
 * A link inside a clickable list row (owner 2026-11-09: one way, was three): it opens its own page, not the row's, and as
 * a real link it also opens in a new tab with a middle click or Ctrl+click
 */
export default function RowLink({ to, children }) {
  return <Link as={RouterLink} to={to} color="blue.600" onClick={(e) => e.stopPropagation()}>{children}</Link>;
}
