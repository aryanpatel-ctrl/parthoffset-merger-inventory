import { API_BASE_URL } from "../../config/constants";
import { buildHeaders } from "../../api/client";

/**
 * Print a document: its PDF, made on the server (ERPNext: Print opens the document's print format), opened in a new
 * tab for the browser's print. The tab is opened at the click (a tab opened after the download is blocked as a popup);
 * if the browser blocks it anyway, the PDF is saved instead. Signed in: the token goes in the headers, never in the
 * address. Throws the server's reason when it refuses (shown by the caller's toast)
 */
export async function openPdf(endpoint, fileName = "document.pdf") {
  const tab = window.open("", "_blank");
  if (tab) tab.document.title = fileName;
  try {
    const response = await fetch(`${API_BASE_URL}${endpoint}`, { headers: buildHeaders() });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.message || "Could not make the PDF");
    }
    const href = URL.createObjectURL(await response.blob());
    if (tab) tab.location.href = href;
    else {
      const link = document.createElement("a");
      link.href = href;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
    }
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
  } catch (e) {
    tab?.close();
    throw e;
  }
}
