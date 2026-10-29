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

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.errors[0] || "Internal Server Error");
    }

    return result.files;
  } catch (error) {
    console.error("Error uploading file:", error);
    return [];
  }
};
