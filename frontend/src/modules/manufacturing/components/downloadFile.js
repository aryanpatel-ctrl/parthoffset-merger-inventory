import { API_BASE_URL, STORAGE_KEYS } from "../../../config/constants";

/** A file from the server, saved by the browser under this name. Refused or failed: the error says so */
export default async function downloadFile(path, name) {
  const res = await fetch(`${API_BASE_URL}${path}`, { headers: { Authorization: `Bearer ${localStorage.getItem(STORAGE_KEYS.ACCESS_TOKEN)}` } });
  if (!res.ok) throw new Error("The file could not be made");
  const url = window.URL.createObjectURL(await res.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
}
