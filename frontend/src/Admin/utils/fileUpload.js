import apiClient from "../../api/client";

export const fileUpload = async (file, folder) => {
  const formData = new FormData();
  // Handle single and multiple files
  if (Array.isArray(file)) {
    file.forEach((file) => formData.append("files", file));
  } else {
    formData.append("files", file);
  }
  formData.append("folderName", folder);

  try {
    // The API client: the app's host (a LAN address too), the sign-in, and a refusal in the server's own words
    const result = await apiClient.upload(`/upload?folderName=${encodeURIComponent(folder)}`, formData);

    // Refused: the server's own words (owner 2026-11-11: "Error uploading file" said nothing, and the form went on as if
    // the file were there). Every caller catches this and shows its message
    if (!result || result.status === false || !Array.isArray(result.files) || !result.files.length) {
      throw new Error(result?.message || result?.errors?.[0] || "Upload failed");
    }

    return result.files;
  } catch (error) {
    console.error("Error uploading file:", error);
    throw error instanceof Error ? error : new Error("Upload failed");
  }
};
