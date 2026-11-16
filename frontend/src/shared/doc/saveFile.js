import { API_BASE_URL } from "../../config/constants";
import { buildHeaders } from "../../api/client";

/**
 * Save a file the server makes (a list's Excel, a document's PDF): signed in, the token in the headers, never in the
 * address. Throws the server's reason when it refuses (the caller's toast shows it)
 */
export async function saveFile(endpoint, fileName = "file") {
  const response = await fetch(`${API_BASE_URL}${endpoint}`, { headers: buildHeaders() });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message || "Could not make the file");
  }
  const href = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = href;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}
