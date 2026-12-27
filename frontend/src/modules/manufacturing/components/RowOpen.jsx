import { Tooltip } from "@chakra-ui/react";
import { InfoOutlineIcon, ViewIcon } from "@chakra-ui/icons";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";

/**
 * A manufacturing list row's Open action, inside the row's ⋮ menu: the same eye button as the View of the Job Sheet
 * Preparation list, for rows that open a page of their own (an operation on the Shop Floor, a downtime entry, a job work
 * order) rather than the list's own view page. info: another icon, where the list has its own View eye beside it
 */
export default function RowOpen({ onOpen, label = "Open", testId, info = false }) {
  return (
    <Tooltip label={label} closeOnClick shouldWrapChildren isFocusable={false} closeOnPointerDown>
      <CustomIconButton
        designType={3}
        icon={info ? <InfoOutlineIcon color="#275B9B" /> : <ViewIcon color="#275B9B" />}
        onClick={(e) => { e.currentTarget.blur(); onOpen(); }}
        aria-label={label}
        size="sm"
        data-testid={testId}
      />
    </Tooltip>
  );
}
