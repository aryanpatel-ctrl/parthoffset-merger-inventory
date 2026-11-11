const serverUrl = import.meta.env.VITE_SERVER_URL;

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
    const response = await fetch(
      // `${urlCreator(["custom-api", "file-upload"])}`,
      `${serverUrl}/upload?folderName=${folder}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${localStorage.getItem("admin_accessToken")}`,
        },
        body: formData,
      }
    );

    const result = await response.json().catch(() => ({}));

    // Refused: the server's own words (owner 2026-11-11: "Error uploading file" said nothing, and the form went on as if
    // the file were there). Every caller catches this and shows its message
    if (!response.ok || result.status === false || !Array.isArray(result.files) || !result.files.length) {
      throw new Error(result.message || result.errors?.[0] || `Upload failed (${response.status})`);
    }

    return result.files;
  } catch (error) {
    console.error("Error uploading file:", error);
    throw error instanceof Error ? error : new Error("Upload failed");
  }
};
