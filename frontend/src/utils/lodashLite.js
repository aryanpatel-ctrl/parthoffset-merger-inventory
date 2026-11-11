/**
 * The three lodash functions the app uses as `_.x`, without the whole library (owner 2026-11-10, C4: 72 KB → the
 * functions' own code). `import _ from "…/utils/lodashLite"` keeps `_.cloneDeep(…)` as written.
 */
import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";
import isEqualWith from "lodash/isEqualWith";

export { cloneDeep, isEqual, isEqualWith };
export default { cloneDeep, isEqual, isEqualWith };
