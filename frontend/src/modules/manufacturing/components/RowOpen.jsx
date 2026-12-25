import { Tooltip } from "@chakra-ui/react";
import { ViewIcon } from "@chakra-ui/icons";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";

/**
 * A manufacturing list row's Open action, inside the row's ⋮ menu: the same eye button as the View of the Job Sheet
 * Preparation list, for rows that open a page of their own (an operation on the Shop Floor, a downtime entry, a job work
 * order) rather than the list's own view page
 */
export default function RowOpen({ onOpen, label = "Open", testId }) {
  return (
    <Tooltip label={label} closeOnClick shouldWrapChildren isFocusable={false} closeOnPointerDown>
      <CustomIconButton
        designType={3}
        icon={<ViewIcon color="#275B9B" />}
        onClick={(e) => { e.currentTarget.blur(); onOpen(); }}
        aria-label={label}
        size="sm"
        data-testid={testId}
      />
    </Tooltip>
  );
}
