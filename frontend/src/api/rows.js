/**
 * What an API answer holds, whatever shape it came in: the one place the screens read it (lists, dropdowns, pickers).
 *
 *   rowsOf(res)                 the rows of a list: [...], { data: [...] }, { data: { data: [...] } }, a page
 *                               ({ data: { data: { data: [...] } } }) or { docs: [...] }; [] when none
 *   dataOf(res, [])             the answer's data (nested data.data, a page's docs), [] when it is no list
 *   dataOf(res, null)           one record ({ status, data: record } or { data: { data: record } }): the record, or
 *                               the default when the answer holds none ({ data: null })
 */

/** The rows of a list answer ([] when none) */
export const rowsOf = (res) => {
  if (Array.isArray(res)) return res;
  for (const rows of [res?.data, res?.data?.data, res?.data?.data?.data, res?.docs, res?.data?.docs, res?.data?.data?.docs]) {
    if (Array.isArray(rows)) return rows;
  }
  return [];
};

/** The answer's data: a list when the default is a list (else the default), otherwise the data or the default */
export const dataOf = (response, defaultValue = []) => {
  if (!response) return defaultValue;
  // { data: null } is an answer that holds nothing, not a record
  const responseData = response.data !== undefined ? response.data : response;
  let data = responseData;
  if (responseData?.data?.data) data = responseData.data.data;
  else if (responseData?.data) data = responseData.data;
  if (Array.isArray(defaultValue)) {
    // A paginated answer: its docs (only for a list: a record may have a docs field of its own)
    if (data?.docs && Array.isArray(data.docs)) data = data.docs;
    return Array.isArray(data) ? data : defaultValue;
  }
  return data ?? defaultValue;
};
